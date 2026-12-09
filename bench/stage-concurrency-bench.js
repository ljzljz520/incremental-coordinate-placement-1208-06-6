#!/usr/bin/env node
/**
 * 舞台贴位单 · 4 终端并发改签压测闸门。
 *
 * 启动真实的 stage-serve 子进程（端口 0，自动读取 STAGE_SERVER_READY），
 * 建立 4 个各自持有 SSE 连接 + 独立事件副本的终端；先下发 40 条贴位，
 * 再由 4 个终端同时发起每轮 40 笔改签（每终端 10 笔、落在各自标记子集）。
 *
 * 对每笔改签测量：从本终端收到 /api/revise 回执（拿到 seq+hash）起，
 * 到全部 4 个终端副本都应用到该 seq 且场景哈希一致为止的耗时。
 * 汇总最近秩 P95，闸门：P95 < 105 ms，否则退出码 1。
 *
 * 双核模拟：
 *   taskset -c 0,1 npm run bench:stage
 *   taskset -c 0,1 node bench/stage-concurrency-bench.js
 * （CPU 亲和性由父进程继承给服务端子进程。）
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { StageMarkBoard } from '../src/stage/markboard.js';
import { consumeSse } from '../src/stage/sse.js';
import { encodeRecord, LABEL_PALETTE } from '../src/stage/protocol.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GATE_P95_MS = 105;
const TERMINAL_COUNT = 4;
const CUES_PER_SIDE = 20;
const REVISIONS_PER_TERMINAL = 10;

const pad3 = (n) => String(n).padStart(3, '0');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const args = { rounds: 3, json: null };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--rounds=')) args.rounds = Number(arg.slice('--rounds='.length));
    else if (arg.startsWith('--json=')) args.json = arg.slice('--json='.length);
  }
  return args;
}

function cpuAffinity() {
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const match = status.match(/^Cpus_allowed_list:\s*(.+)$/m);
    return match ? match[1].trim() : 'unknown';
  } catch {
    return 'unknown';
  }
}

function percentileNearestRank(sorted, p) {
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, rank)];
}

function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const sum = samples.reduce((a, b) => a + b, 0);
  return {
    count: samples.length,
    min: sorted[0],
    p50: percentileNearestRank(sorted, 50),
    p95: percentileNearestRank(sorted, 95),
    p99: percentileNearestRank(sorted, 99),
    max: sorted[sorted.length - 1],
    mean: sum / samples.length,
  };
}

function cueRouteText(side, count, idPrefix) {
  const lines = [];
  for (let i = 1; i <= count; i += 1) {
    lines.push(encodeRecord({
      kind: 'cue',
      route: side,
      side,
      markId: `${idPrefix}-${side}-${pad3(i)}`,
      actor: `压测${side}侧演员${i}`,
      color: LABEL_PALETTE[i % LABEL_PALETTE.length].hex,
      xMilli: (i - count / 2) * 10_000,
      yMilli: (i % 5) * 2_500,
    }));
  }
  return `${lines.join('\n')}\n`;
}

function startServer() {
  const script = join(ROOT, 'scripts', 'stage-serve.js');
  if (!existsSync(script)) throw new Error(`missing server script: ${script}`);
  // Empty board: the bench seeds its own 40 cues before terminals traffic, so
  // every replica's event log is exactly the server's log and hashes compare.
  const child = spawn(process.execPath, [script, '--port=0', '--no-fixture'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let ready = null;
  let serverExited = null;
  const readyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stage server ready timeout (30s)')), 30_000);
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^STAGE_SERVER_READY\s+(\{.*\})\s*$/);
        if (match) {
          clearTimeout(timer);
          ready = JSON.parse(match[1]);
          resolve(ready);
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      process.stderr.write(`[server] ${chunk}`);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      serverExited = { code, signal };
      clearTimeout(timer);
      if (!ready) reject(new Error(`stage server exited before ready: code=${code} signal=${signal}`));
    });
  });

  return {
    child,
    readyPromise,
    getReady: () => ready,
    getExited: () => serverExited,
    async stop() {
      if (child.killed || child.exitCode !== null) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 4000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGTERM');
      });
    },
  };
}

class BenchTerminal {
  constructor(url, index) {
    this.url = url;
    this.index = index;
    this.abort = new AbortController();
    this.replica = new StageMarkBoard();
    this.hashes = new Map();
    this.waiters = new Map();
    this.hello = null;
    this.closed = false;
  }

  async connect() {
    this.response = await fetch(`${this.url}/api/events`, { signal: this.abort.signal });
    this.streamDone = consumeSse(
      this.response,
      ({ event, data }) => {
        if (event === 'hello') {
          this.hello = data;
          return;
        }
        if (event === 'cue') {
          this.replica.applyEvent(data.event);
          this.hashes.set(data.seq, data.hash);
          const waiter = this.waiters.get(data.seq);
          if (waiter && waiter.hash === data.hash) {
            this.waiters.delete(data.seq);
            waiter.resolve();
          }
        }
      },
      { signal: this.abort.signal },
    ).catch((error) => {
      if (!this.closed) console.error(`[terminal ${this.index}] SSE error:`, error?.message ?? error);
    });

    const started = performance.now();
    while (!this.hello) {
      if (performance.now() - started > 8000) throw new Error(`terminal ${this.index} hello timeout`);
      await delay(5);
    }
  }

  /** Resolve once this terminal's replica has applied seq with the given hash. */
  waitForHash(seq, hash) {
    if (this.hashes.get(seq) === hash) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(seq);
        reject(new Error(`terminal ${this.index} converged timeout at seq ${seq}`));
      }, 8000);
      this.waiters.set(seq, {
        hash,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }

  async close() {
    this.closed = true;
    this.abort.abort();
    try {
      await this.response?.body?.cancel();
    } catch {
      // The SSE reader owns the lock; abort settles the pending read.
    }
    await this.streamDone;
  }
}

async function postJson(url, path, body) {
  const response = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path} failed ${response.status}: ${data.error ?? ''}`);
  return data;
}

async function waitAllReplicasAtLeast(terminals, count, timeoutMs = 10_000) {
  const started = performance.now();
  while (terminals.some((t) => t.replica.eventCount < count)) {
    if (performance.now() - started > timeoutMs) {
      throw new Error(`replicas did not reach ${count} events: ${terminals.map((t) => t.replica.eventCount).join(',')}`);
    }
    await delay(5);
  }
}

async function runRound(terminals, round, idPrefix) {
  const revisions = [];
  for (let t = 0; t < TERMINAL_COUNT; t += 1) {
    for (let r = 0; r < REVISIONS_PER_TERMINAL; r += 1) {
      const side = t % 2 === 0 ? 'L' : 'R';
      const mark = (t * 3 + r) % 10 + 1;
      revisions.push({ t, side, mark, seq: null, hash: null, ackAt: 0, latencyMs: 0 });
    }
  }

  await Promise.all(revisions.map(async (rev) => {
    const ack = await postJson(terminals[0].url, '/api/revise', {
      side: rev.side,
      markId: `${idPrefix}-${rev.side}-${pad3(rev.mark)}`,
      x: String(100 + rev.mark + round),
      y: String(-50 - rev.mark - round),
    });
    rev.seq = ack.seq;
    rev.hash = ack.hash;
    rev.ackAt = performance.now();
    await Promise.all(terminals.map((term) => term.waitForHash(rev.seq, rev.hash)));
    rev.latencyMs = performance.now() - rev.ackAt;
  }));

  return revisions;
}

async function main() {
  const args = parseArgs(process.argv);
  const affinity = cpuAffinity();
  console.log('');
  console.log('============================================================');
  console.log(' 舞台贴位单 · 4 终端并发改签 P95 压测闸门');
  console.log('============================================================');
  console.log(`Node: ${process.version} · CPU 亲和性: ${affinity}${affinity.includes(',') || affinity.includes('-') ? '（多核）' : '（单核）'}`);
  console.log(`轮次: ${args.rounds}（每轮 ${TERMINAL_COUNT} 终端 × ${REVISIONS_PER_TERMINAL} 笔 = ${TERMINAL_COUNT * REVISIONS_PER_TERMINAL} 笔）`);
  console.log(`闸门: P95 < ${GATE_P95_MS} ms（回执 → 4 终端画面哈希全部一致）`);
  console.log('');

  const server = startServer();
  const terminals = [];
  let allSamples = [];
  let roundStats = [];
  let convergence = null;
  let gatePass = false;
  let summary = null;

  try {
    const ready = await server.readyPromise;
    const url = ready.url;
    console.log(`[bench] 服务就绪: ${url}（pid ${server.child.pid}）`);

    for (let t = 0; t < TERMINAL_COUNT; t += 1) {
      const terminal = new BenchTerminal(url, t);
      await terminal.connect();
      terminals.push(terminal);
      console.log(`[bench] 终端 ${t + 1} SSE 已连接（hello seq ${terminal.hello.seq} hash ${terminal.hello.hash}）`);
    }

    const idPrefix = 'BENCH';
    console.log(`[bench] 下发 ${CUES_PER_SIDE} 条/侧贴位（共 ${CUES_PER_SIDE * 2} 条）…`);
    await postJson(url, '/api/feed', { route: 'left', chunk: cueRouteText('L', CUES_PER_SIDE, idPrefix) });
    await postJson(url, '/api/feed', { route: 'right', chunk: cueRouteText('R', CUES_PER_SIDE, idPrefix) });
    await waitAllReplicasAtLeast(terminals, CUES_PER_SIDE * 2);
    console.log('[bench] 4 个终端均已收到全部种子贴位（各 40 个事件）。');
    console.log('');

    for (let round = 1; round <= args.rounds; round += 1) {
      const t0 = performance.now();
      const revisions = await runRound(terminals, round, idPrefix);
      const samples = revisions.map((r) => r.latencyMs);
      const st = stats(samples);
      roundStats.push({ round, ...st });
      allSamples.push(...samples);
      console.log(
        `[bench] 第 ${round} 轮完成（${revisions.length} 笔，墙钟 ${(performance.now() - t0).toFixed(0)} ms）：` +
        `P50 ${st.p50.toFixed(2)} · P95 ${st.p95.toFixed(2)} · P99 ${st.p99.toFixed(2)} · max ${st.max.toFixed(2)} ms`,
      );
    }

    const finalState = await fetch(`${url}/api/state`).then((r) => r.json());
    const replicaHashes = terminals.map((t) => t.replica.sceneHashAt());
    convergence = {
      serverHash: finalState.hash,
      replicaHashes,
      allMatch: replicaHashes.every((h) => h === finalState.hash) && new Set(replicaHashes).size === 1,
      eventCount: finalState.scene.eventCount,
    };
    console.log('');
    console.log(`[bench] 终态一致性: 服务端 ${convergence.serverHash} · 4 副本 ${convergence.allMatch ? '全部相同' : '不一致!'}`);

    summary = stats(allSamples);
    gatePass = summary.p95 < GATE_P95_MS && convergence.allMatch;

    console.log('');
    console.log('------------------------- 延迟统计（回执→全场一致） -------------------------');
    console.log(`样本数 ${summary.count} · 最小 ${summary.min.toFixed(2)} ms · 均值 ${summary.mean.toFixed(2)} ms`);
    console.log(`P50 ${summary.p50.toFixed(2)} ms · P95 ${summary.p95.toFixed(2)} ms · P99 ${summary.p99.toFixed(2)} ms · 最大 ${summary.max.toFixed(2)} ms`);
    console.log('---------------------------------------------------------------------------');
    console.log('');
    if (gatePass) {
      console.log(`✅ BENCH PASS：P95 ${summary.p95.toFixed(2)} ms < ${GATE_P95_MS} ms，且 4 终端场景哈希一致。`);
    } else {
      console.log(`❌ BENCH FAIL：P95 ${summary.p95.toFixed(2)} ms（闸门 < ${GATE_P95_MS} ms）${convergence.allMatch ? '' : '；终态哈希不一致'}`);
    }

    if (args.json) {
      const report = {
        gate: gatePass ? 'PASS' : 'FAIL',
        gateP95LimitMs: GATE_P95_MS,
        affinity,
        node: process.version,
        rounds: args.rounds,
        generatedAt: new Date().toISOString(),
        summary,
        roundStats,
        convergence,
        samples: allSamples.map((v) => Number(v.toFixed(3))),
      };
      writeFileSync(resolve(ROOT, args.json), `${JSON.stringify(report, null, 2)}\n`);
      console.log(`[bench] JSON 报告已写入 ${args.json}`);
    }
  } catch (error) {
    console.error('');
    console.error(`❌ BENCH ERROR: ${error?.stack ?? error}`);
    gatePass = false;
  } finally {
    for (const terminal of terminals) {
      await terminal.close().catch(() => {});
    }
    await server.stop();
    const exited = server.getExited();
    if (exited) console.log(`[bench] 服务子进程已退出 code=${exited.code} signal=${exited.signal}`);
  }

  process.exit(gatePass ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

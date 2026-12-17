# @agentix-e/micro-kinetic

> **将 2026 年菲尔兹奖得主邓煜的动理学理论（Kinetic Theory）应用于微服务根因分析**

[![pnpm](https://img.shields.io/badge/pnpm-9.x-blue)](https://pnpm.io)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)](https://www.typescriptlang.org/)
[![Vitest](https://img.shields.io/badge/test-vitest-brightgreen)](https://vitest.dev)
[![License](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

---

## 概述

Micro-Kinetic 是**一个 npm 包**，通过 **14 个子路径导出**暴露全部能力，将邓煜（Yu Deng）在 2026 年获得菲尔兹奖的动理学理论——从牛顿方程严格推导玻尔兹曼方程的数学工具——**精确映射到微服务系统的根因分析（RCA）、告警降噪和故障传播建模**。

这不仅是另一个 AIOps 工具。这是**第一次有人尝试从第一性原理出发**，用数学严格的动理学方程来建模微服务集群的行为。

### 为什么是"动理学"？

邓煜的核心突破：

> **"证明了从微观粒子相互作用的牛顿方程，可以严格导出描述宏观气体行为的玻尔兹曼方程——解决了希尔伯特 125 年前提出的第六问题。"**

这一成果的本质是建立了**微观 ↔ 宏观的数学桥梁**。而微服务 RCA 正是在做同样的事：从单个服务调用（微观）推导全局系统故障（宏观）。

---

## 六个理论映射

| 邓煜的数学工具                   | Micro-Kinetic 子路径               | 工程价值                              |
| :------------------------------- | :--------------------------------- | :------------------------------------ |
| **碰撞树 (Collision Tree)**      | `@agentix-e/micro-kinetic/tree`    | NP-hard 全图 RCA → 树上多项式可解     |
| **切割算法 (Cutting Algorithm)** | `@agentix-e/micro-kinetic/cutting` | 内存泄漏/连接池耗尽等慢性劣化严格检测 |
| **Stosszahlansatz**              | `@agentix-e/micro-kinetic/noise`   | 有数学依据的降噪阈值，非经验魔法常量  |
| **BBGKY Hierarchy**              | `@agentix-e/micro-kinetic/scaling` | 多服务关联分析的复杂度控制            |
| **Boltzmann-Grad 极限**          | `@agentix-e/micro-kinetic/scaling` | 故障概率 P_fault(N) 的渐近估计        |
| **波动理学方程 (WKE)**           | `@agentix-e/micro-kinetic/wave`    | 告警传播速度/衰减/预测                |

---

## 安装

```bash
pnpm add @agentix-e/micro-kinetic
```

一条命令即可：运行依赖（`numpy-ts`、`ubique`、`decimal.js`、`simple-statistics`）随包安装，不需要手动安装任何 peer 依赖，也不需要判断自己需要哪个子包。

> 只想引用核心 RCA 引擎、不要 CLI 与其它能力时，从子路径导入即可：`import { TreeRCAEngine } from '@agentix-e/micro-kinetic/tree'`。同一份源码，类身份与主入口完全一致，不会拉起重依赖。

---

## 快速开始

### 30 秒：一行出根因

```typescript
import { analyze } from '@agentix-e/micro-kinetic';

const rootCauses = await analyze(callGraph, metrics, 3);

for (const r of rootCauses) {
  console.log(
    `#${r.rank} ${r.serviceId} — ${r.faultType.category} — ${(r.confidence * 100).toFixed(1)}%`,
  );
}
```

`graph` 与 `metrics` 的形状见下方「5 分钟」示例；`analyze` 默认装配 `full` 场景（碰撞树 + 慢性检测 + 降噪 + 标度 + 波动）。需要降噪使用真实告警、而不是从指标派生告警时，传 `{ alerts }`。

输入形状不对时，报错会点名是哪个字段（`graph.nodes must be a Map…`、`graph.edges[0].to names 'x', which is not in graph.nodes`），不会把栈帧抛在引擎深处。手上有 JSON 文档而不是 Map 时，用 `buildCallGraph(doc)` 与 `buildMetricMap(doc)` 适配——CLI 读文件走的就是同一对函数。

### 5 分钟：完整控制（DI 容器、场景与引擎）

下面所有符号都来自同一个包名——伞包已经覆盖 `core`/`tree`/`cutting`/`noise`/`scaling`/`wave`/`ai`/`optimize`/`storage-*` 的全部导出，不需要再记第二个包名。

```typescript
import { Container, DI_TOKENS, registerTreeModule } from '@agentix-e/micro-kinetic';

// 1. 创建 DI 容器并注册引擎
const container = new Container();
registerTreeModule(container);

// 2. 构建服务调用图（label 可省略，默认 {}）
const callGraph = {
  nodes: new Map([
    ['gw', { id: 'gw', name: 'api-gateway', namespace: 'prod', labels: {} }],
    ['svc-a', { id: 'svc-a', name: 'orders', namespace: 'prod', labels: {} }],
    ['svc-b', { id: 'svc-b', name: 'payments', namespace: 'prod', labels: {} }],
    ['db', { id: 'db', name: 'postgres', namespace: 'prod', labels: {} }],
  ]),
  edges: [
    { from: 'gw', to: 'svc-a', type: 'REST', callRate: 100, p99Latency: 10, errorRate: 0 },
    { from: 'gw', to: 'svc-b', type: 'REST', callRate: 80, p99Latency: 15, errorRate: 0 },
    { from: 'svc-a', to: 'db', type: 'gRPC', callRate: 200, p99Latency: 5, errorRate: 0.01 },
    { from: 'svc-b', to: 'db', type: 'gRPC', callRate: 150, p99Latency: 3, errorRate: 0.02 },
  ],
  systemLoad: 0.6,
};

// 3. 提供指标数据
const metrics = new Map();
const times = [0, 60000, 120000, 180000, 240000, 300000];
metrics.set('db', [
  {
    label: 'cpu',
    timestamps: times,
    values: new Float64Array([20, 45, 65, 82, 93, 97]),
    unit: '%',
  },
]);

// 4. 运行 RCA
const engine = container.resolve(DI_TOKENS.RCA_ENGINE);
const faultGraph = engine.buildFaultGraph(callGraph, metrics);
const results = await engine.analyze(faultGraph, 3);
```

### CLI 使用

```bash
# 分析服务图（graph/metrics 为上面的 JSON 形式）
micro-kinetic analyze graph.json metrics.json --top-k 5 --scenario full

# 附带真实告警（不传则从指标派生；输出会说明用了多少条）
micro-kinetic analyze graph.json metrics.json --alerts alerts.json

# 告警降噪
micro-kinetic denoise alerts.json

# 运行 benchmark：必须给出数据集目录，未接线数据集会报错而不会编造分数
micro-kinetic benchmark --dataset rcaeval-re1 --data-dir ./data/RE1
```

> `aiops-kinetic` 是同一入口的别名，旧文档中的命令继续可用。
> `--scenario` 可选 `acute`（仅碰撞树，最快）、`chronic`、`alert-storm`、`full`（默认）。

---

## 包结构

一个发布包 `@agentix-e/micro-kinetic`，14 个子路径导出（`.` 主入口 + 13 个域）。一份 `package.json`、一份 `vitest.config.ts`、一次 tsup 双格式构建，无 Nx / workspace / Changesets 编排。

```
@agentix-e/micro-kinetic/          （唯一发布包：CLI + Pipeline + 场景 API + 全部符号）
├── .                        → 主入口（伞包，旧 514 符号零丢失）
├── ./core                   → 零依赖契约层（类型 + DI + 不变量）
├── ./ai                     → Embedding / LLM provider 抽象（DeepSeek、智谱、离线 TF-IDF）
├── ./tree                   → 碰撞树 RCA 引擎
├── ./cutting                → 切割算法（慢性劣化检测）
├── ./noise                  → Stosszahlansatz 告警降噪
├── ./scaling                → BBGKY + Boltzmann-Grad 标度分析
├── ./wave                   → 波动理学告警传播
├── ./causal                 → 因果溯源（测量工具用；不进入主入口命名空间）
├── ./optimize               → 权重搜索与消融
├── ./storage-fs             → 文件系统存储
├── ./storage-browser        → 浏览器存储
├── ./storage-remote         → 远端存储
├── ./kinetic                → 伞包入口别名
└── bin/cli.js               → micro-kinetic / aiops-kinetic
```

---

## 测试与覆盖率

单一 `vitest --coverage` 覆盖全部 `src/**`，四个维度（statements / branches / functions / lines）各自门禁 **≥95%**；
本地与 CI 同一条命令，任一项不达标即失败——没有 `continue-on-error`，没有跳过用例，没有 `|| true`。
当前全仓 **460 个测试文件 / 11,024 个用例**（`pnpm verify`），覆盖率实测 99.25 / 98.51 / 99.15 / 99.36。

---

## 文档

- [架构设计](./ARCHITECTURE.md) — 高层架构和设计决策
- [用户指南](./USER_GUIDE.md) — 详细使用指南和场景示例
- [贡献指南](./CONTRIBUTING.md) — 如何贡献代码

---

## 依赖选型

| 依赖                | 用途          | 选择理由                               |
| ------------------- | ------------- | -------------------------------------- |
| `numpy-ts`          | 默认数学后端  | 94% NumPy API，1.25× 快于 Python NumPy |
| `ubique`            | WASM 线性代数 | Rust nalgebra，det 快 26×              |
| `decimal.js`        | 任意精度计算  | 独立分解误差避免浮点漂移               |
| `simple-statistics` | 统计分析      | 零依赖纯 JS，全统计方法                |

---

## 许可

MIT © AgentiX-E

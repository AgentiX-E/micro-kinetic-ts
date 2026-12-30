# The FSE'26 raw-log evidence screen — refused, and the axis is closed

Iteration 571. Pre-registered in `docs-repository:PREREGISTRATION_571.md` before the module was
written. No engine change, no `src/` change, digest `95dee7f767b7`; cost **¥0.00** (offline over
the raw corpus; no model, no embedding, no network call).

## 1. The question

Iterations 565–567 closed every decision axis built over the recorded fingerprints and, in 567,
over the logs-free raw prefix (trace topology, edge latency and raw metric onset). Every corpus
`case.json` ends with its largest field, `"logs":[{timestamp, service, level, message}, …]`, and
the 567 reader deliberately cut at that marker (`readRawCasePrefix`). The 568 and 570 audits read
recorded artifacts only. **The FSE'26 raw log stream had never been screened on this panel.**

The product engine does fold a logic-endpoint-filtered log signal into its `log` term, and the
recorded fingerprints carry a folded onset for it. What this screen tests is the raw unfiltered
stream on its own: the first and subsequent entries by level, the post/pre volume shift, the
silence or absence of a service, and the mechanism words in its own messages, as a fixed
two-literal switch (`head → x`) over the recorded five candidates with the 566/567 row arithmetic
and the 566/567 decision rule.

## 2. Data, join, windows and features

- **Panel.** `fingerprints.ndjson` joined to `per-case.ndjson` by `joinReadbackCases` (the
  565/566/567 join): **1 422 cases**, 7 110 candidates (five per case), 22 misses of which **16
  have an accepted candidate among the five** (the 565 coverage bound). Raw log presence:
  **1 231** heads have logs, **864** heads carry a post-injection error-class line, **974** cases
  have at least one alternative with one.
- **Reader.** `parseLogsText` cuts the `logs` array at the last `"logs":` marker of the file,
  parses it and validates every entry (`timestamp` finite, `service`/`level` non-empty strings,
  `message` a string). One file is parsed at a time (38 GB corpus); the runner prints progress
  every 100 cases; all 1 422 files parsed with exit 0.
- **Windows.** `inj = injectTimeMs`, `W = 60 000 ms`: pre `inj − W <= t < inj`, post
  `inj <= t <= inj + W`; entries outside both are ignored. ERROR-class levels are
  `ERROR`, `FATAL`, `SEVERE`; WARN-class is `WARN`. A **mechanism keyword** is any of `refused`,
  `timeout`, `timed out`, `exception`, `unavailable`, `no route`, `unknown host`, `reset`,
  `broken pipe`, `failed`, `failure`, `error` (lowercased message, counted over post error/warn
  entries).
- **Per-service features.** `hasLogs`, `nPre`, `nPost`, `errPre`, `errPost`, `warnPre`, `warnPost`,
  `firstPost`, `firstErr`, `firstWarn` (smallest `t − inj`, or null), `keywordPost`, and
  `rate = (nPost + 1) / (nPre + 1)`.

## 3. The fixed screen

The 19 pre-registered literals (see `docs-repository:PREREGISTRATION_571.md` §4 for the exact
predicates): `error-present`, `error-absent`, `error-more`, `error-2x-head`, `error-earlier`,
`error-earlier-250`, `error-earlier-1000`, `warn-more`, `warn-earlier`, `first-log-earlier`,
`post-lower`, `post-more`, `pre-lower`, `rate-drop-2`, `rate-rise-2`, `keyword-present`,
`keyword-more`, `silent-post`, `absent`; and all 171 unordered two-literal conjunctions. Singles
are diagnostics only. Decision rule (identical to §523/§566/§567): **clears** = `repairs >= 1` and
`ceilingPrecision >= 0.902439`; **supported** = `admitted >= 10` and `repairs >= 3`;
**authorises** = clears and supported and `breakEvenPrecision <= 0.90`; no clearing conjunction ⇒
**REFUSED**, the axis closes with no threshold refit.

## 4. Readings

### Single literals (diagnostics only) — top by ceiling precision

| literal              | admitted | ceiling | repairs | breaks | break-even | ceil-prec |    net |
| -------------------- | -------: | ------: | ------: | -----: | ---------: | --------: | -----: |
| `post-more`          |      935 |      23 |      11 |    905 |   0.980749 |  0.024599 |   −894 |
| `rate-drop-2`        |      707 |      16 |       9 |    689 |   0.984441 |  0.022631 |   −680 |
| `error-absent`       |    1 290 |      28 |      13 |  1 253 |   0.982946 |  0.021705 | −1 240 |
| `warn-more`          |      347 |       7 |       4 |    335 |   0.974063 |  0.020173 |   −331 |
| `first-log-earlier`  |      950 |      12 |       4 |    933 |   0.990526 |  0.012632 |   −929 |
| `rate-rise-2`        |      458 |       4 |       3 |    450 |   0.984716 |  0.008734 |   −447 |
| `keyword-more`       |      386 |       3 |       3 |    383 |   0.992228 |  0.007772 |   −380 |
| `pre-lower`          |    1 076 |       8 |       5 |  1 058 |   0.986059 |  0.007435 | −1 053 |
| `post-lower`         |    1 089 |       8 |       5 |  1 073 |   0.988062 |  0.007346 | −1 068 |
| `error-earlier-1000` |      146 |       1 |       1 |    145 |   0.993151 |  0.006849 |   −144 |
| `error-2x-head`      |      460 |       2 |       2 |    453 |   0.984783 |  0.004348 |   −451 |
| `error-present`      |      974 |       4 |       3 |    965 |   0.991786 |  0.004107 |   −962 |
| `keyword-present`    |      783 |       3 |       3 |    780 |   0.996169 |  0.003831 |   −777 |
| `error-earlier-250`  |      266 |       1 |       1 |    265 |   0.996241 |  0.003759 |   −264 |
| `error-more`         |      542 |       2 |       2 |    535 |   0.987085 |  0.003690 |   −533 |
| `silent-post`        |      568 |       2 |       0 |    556 |   0.982394 |  0.003521 |   −556 |
| `error-earlier`      |      289 |       1 |       1 |    288 |   0.996540 |  0.003460 |   −287 |
| `absent`             |      504 |       0 |       0 |    497 |   0.986111 |  0.000000 |   −497 |
| `warn-earlier`       |       28 |       0 |       0 |     27 |   0.964286 |  0.000000 |    −27 |

No single literal reaches even 3 % ceiling precision: on the cases it admits, the winning
alternative is almost never the accepted service.

### Conjunctions — top by ceiling precision

| conjunction                         | admitted | ceiling | repairs | breaks | break-even | ceil-prec |  net |
| ----------------------------------- | -------: | ------: | ------: | -----: | ---------: | --------: | ---: |
| `warn-more && pre-lower`            |       46 |       4 |       2 |     41 |   0.934783 |  0.086957 |  −39 |
| `warn-more && keyword-more`         |       35 |       3 |       3 |     32 |   0.914286 |  0.085714 |  −29 |
| `error-absent && keyword-more`      |       18 |       1 |       1 |     17 |   0.944444 |  0.055556 |  −16 |
| `warn-more && post-lower`           |       79 |       4 |       2 |     74 |   0.962025 |  0.050633 |  −72 |
| `warn-more && keyword-present`      |       64 |       3 |       3 |     61 |   0.953125 |  0.046875 |  −58 |
| `error-earlier-1000 && warn-more`   |       23 |       1 |       1 |     22 |   0.956522 |  0.043478 |  −21 |
| `post-more && rate-drop-2`          |      273 |      10 |       6 |    262 |   0.974359 |  0.036630 | −256 |
| `error-earlier-250 && warn-more`    |       34 |       1 |       1 |     33 |   0.970588 |  0.029412 |  −32 |
| `error-earlier && warn-more`        |       40 |       1 |       1 |     39 |   0.975000 |  0.025000 |  −38 |
| `error-absent && post-more`         |      855 |      20 |       9 |    826 |   0.978947 |  0.023392 | −817 |
| `error-earlier-1000 && rate-drop-2` |       43 |       1 |       1 |     42 |   0.976744 |  0.023256 |  −41 |
| `warn-more && rate-drop-2`          |      130 |       3 |       2 |    125 |   0.969231 |  0.023077 | −123 |
| `warn-more && first-log-earlier`    |      177 |       4 |       2 |    172 |   0.983051 |  0.022599 | −170 |
| `error-absent && keyword-present`   |       45 |       1 |       1 |     44 |   0.977778 |  0.022222 |  −43 |
| `error-absent && warn-more`         |      185 |       4 |       2 |    179 |   0.978378 |  0.021622 | −177 |

- **Supported conjunctions** (`admitted >= 10`, `repairs >= 3`): **13**. The best of them is
  `warn-more && keyword-more` at 35 admitted / 3 repairs / 32 breaks, ceiling precision
  **0.085714**; the largest repair count is **9** (`error-absent && post-more`, 855 admitted,
  826 breaks, net −817).
- **139 of 171** conjunctions admit at least one case (32 admit none); 91 have `repairs >= 1`.
- **Clearing 0.902439: none. Supported clearing: none. Authorising at 0.90: none.**
  Best ceiling precision **0.086957** (`warn-more && pre-lower`), best supported **0.085714**
  (`warn-more && keyword-more`), max repairs **9**.
- **Verdict: REFUSED by the pre-registered kill rule.**

## 5. Mechanism — why the raw logs do not separate the truth

The readings agree with the pilot's observation and with the 510 direction audit. On the 22
misses the truth is typically the affected service: it goes quiet rather than logging errors,
while its caller (the head the engine ranks first) logs the failures it observes. The literals
that look most like a truth signal are therefore the ones that _credit the affected party_:

- `error-absent` (candidate has no post error) admits 1 290 cases and breaks 1 253 of them;
- `post-more` (candidate logs more after injection) admits 935, repairs 11, breaks 905;
- `rate-drop-2` admits 707, repairs 9, breaks 689;
- `error-present` admits 974, repairs 3, breaks 965.

Across the panel, the log stream is a **consequence** of the fault, broadcast over the caller
graph; the one thing the truth reliably does — nothing, or less — is also what many innocent
callees do. No pair of raw-log literals reverses that: the best pair reaches 0.087 ceiling
precision, a factor of ten below the 0.902439 bar, and the supported set's best is 0.086.

## 6. What this does and does not claim

- It is a screen over recorded raw evidence; it tests no model, estimates no model accuracy,
  changes no engine number, weight or default.
- The 16-of-22 coverage bound caps repairs independently of any predicate; a literal can only
  flip within the recorded five, and none of the clearing candidates inherits from that bound.
- The grid is in-sample: the maximum over 171 conjunctions is an optimistic bound. Even that
  bound is 0.087, so the refusal is not a threshold artefact.
- The engine's folded `log` term and the recorded fingerprints remain what they were; this axis
  closes **the raw, unfiltered log stream as a candidate evidence surface**.

## 7. Decision, reproduction and verification

Per `docs-repository:PREREGISTRATION_571.md` §5 the refusal **closes the FSE'26 raw-log evidence
axis**: no threshold refit, no follow-up log feature or literal fitted on the same 22 misses.
No engine change, no `src/` change; engine digest `95dee7f767b7`.

```
pnpm exec tsx benchmarks/src/run-log-evidence-screen.ts \
  --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> \
  --data-dir <rcabench/json> [--out <json>]
```

- `benchmarks/src/log-evidence-screen.ts` (21 unit tests, **100 / 100 / 100 / 100** statements /
  branches / functions / lines, v8, no mocks), runner `benchmarks/src/run-log-evidence-screen.ts`
  (24 m 19 s wall, exit 0, 1 422 cases, 38 GB corpus streamed one file at a time), allow-list
  entry.
- `pnpm verify` green: **513 files / 12 162 tests**, Prettier clean, oxlint 0 errors, typecheck
  clean, scoring-contract digest `80512ad00abc35a93282770bcb05acb7e55a98bc44dd22780cb6378ca02f9550`
  (`byte-identical=true`, probes 3/3, boundary 14/14, host-boundary 0 violations).
- `pnpm coverage` green: overall **99.60 / 98.55 / 99.54 / 99.73 %** (statements / branches /
  functions / lines); `log-evidence-screen.ts` **100 / 100 / 100 / 100** (21 tests).
- Cost **¥0.00**, 0 tokens, no model/embedding/network call.

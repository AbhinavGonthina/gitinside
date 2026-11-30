// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseGraph, type ArchitectureGraph, type GraphNode } from "@gitinside/schema";
import { describe, expect, it } from "vitest";
import { renderDiagram } from "./diagram.js";

// The README image's exact bytes, pinned: an image is cached by commit, so a
// change that moves one pixel must be deliberate (M4b.3b2 moved the image off
// the prototype's model with these unchanged). Hashes of every fixture's
// golden graph and of a wrapped synthetic one, in each theme. After an
// intended change, update the hashes from the failure and say why in the commit.

const FIXTURES = join(process.cwd(), "../../fixtures");

const fixtures = readdirSync(FIXTURES)
  .filter((name) => existsSync(join(FIXTURES, name, "expected.json")))
  .sort();

const graphOf = (name: string): ArchitectureGraph =>
  parseGraph(JSON.parse(readFileSync(join(FIXTURES, name, "expected.json"), "utf8")));

/**
 * Two layers that wrap (12 datastores, 6 backend services) with lines into
 * and out of wrapped sub-columns, along a lane beside one, and in parallel
 * between one pair, which no fixture has.
 */
function wrapped(): ArchitectureGraph {
  const base = graphOf("shop-demo");
  const root: GraphNode = { id: "system:wide", kind: "system", label: "wide", parentId: null };
  const services = Array.from(
    { length: 7 },
    (_, i): GraphNode => ({
      id: `service:s${i}/`,
      kind: "service",
      label: `@wide/service-${i}`,
      parentId: root.id,
      layer: i === 0 ? "frontend" : "backend",
      root: `s${i}`,
    }),
  );
  const stores = Array.from(
    { length: 12 },
    (_, i): GraphNode => ({
      id: `datastore:infra/db${i}`,
      kind: "datastore",
      label: `db${i}`,
      parentId: root.id,
      layer: "data",
      engine: "postgres",
    }),
  );
  const edge = (from: string, to: string, kind: "calls" | "reads" | "writes") => ({
    id: `${kind}:${from}->${to}`,
    kind,
    from,
    to,
    confidence: "exact" as const,
    sites: [],
  });
  return {
    ...base,
    repo: { owner: "acme", name: "wide", sha: "0123456789abcdef0123456789abcdef01234567" },
    nodes: [root, ...services, ...stores],
    edges: [
      edge("service:s0/", "service:s3/", "calls"),
      edge("service:s1/", "service:s6/", "calls"),
      edge("service:s1/", "service:s4/", "calls"),
      edge("service:s2/", "datastore:infra/db0", "reads"),
      edge("service:s5/", "datastore:infra/db7", "writes"),
      edge("service:s6/", "datastore:infra/db11", "reads"),
      // Parallel lines between neighboring sub-columns.
      edge("service:s6/", "datastore:infra/db2", "reads"),
      edge("service:s6/", "datastore:infra/db2", "writes"),
      edge("service:s0/", "datastore:infra/db3", "reads"),
    ],
    warnings: [],
  };
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

describe("renderDiagram bytes", () => {
  it("draws every fixture and a wrapped graph exactly as before", () => {
    const graphs: [string, ArchitectureGraph][] = [
      ...fixtures.map((name): [string, ArchitectureGraph] => [name, graphOf(name)]),
      ["(wrapped)", wrapped()],
    ];
    const actual = Object.fromEntries(
      graphs.map(([name, graph]) => [
        name,
        (["auto", "dark", "light"] as const).map((theme) => sha(renderDiagram(graph, { theme }))),
      ]),
    );
    expect(actual).toEqual(EXPECTED);
  });
});

/** `auto`, `dark`, `light`: the first 16 hex digits of each SVG's SHA-256. */
const EXPECTED: Record<string, string[]> = {
  "(wrapped)": ["deb075b6bf4dccca", "9975f5ccf8422130", "fc156e6e458900a0"],
  "ambiguous-routes": ["f6fc365004c3fac0", "072e898f2475e408", "f3e83a2b18d48624"],
  "axios-baseurl-instance": ["8f9e58cbf579f118", "db7a9fd293ab190f", "87b6aa201ac04dc1"],
  "axios-defaults": ["9a41364376ea30fe", "903e1f84ae26d897", "90329d742c6f290b"],
  "checker-crash": ["9ad3cd1ca9d2a5d3", "d1fca9dd0afd2e51", "1032d01b33fc2f77"],
  "class-field-base": ["0f49bf3480063c30", "90c96b4ca1a5ecbb", "9b04efc32328d771"],
  "compose-and-env": ["b6618b99ea80f918", "23ed7bbed43183c3", "37f6b284edd90c05"],
  "conditional-method": ["57ac83f7cd5296fc", "f374c9b891309f83", "e77e234ad9db54c5"],
  "conditional-spread-method": ["c008213a195d3094", "4cd4041530228760", "d0abec034df6c3b8"],
  "conditional-urls": ["7b80835ae2dfcaff", "b3eda9136ca3c9be", "f958152dcfcae400"],
  "config-wrapper": ["9b37fdeb4f08d807", "d1474590e6a2dab0", "4e7661c56985e3aa"],
  "destructured-method": ["b1a351638da107c7", "c51786ca888391bd", "4caaca0c55e392df"],
  "diff-broken-base": ["bcd4b43a268fe1d4", "8f4f6940b880d91a", "1697898c7befd3f1"],
  "diff-broken-head": ["857887a7f6f7aafb", "ad567ab1bb9a6594", "6e90d6f1aea7b8a5"],
  "diff-export-base": ["3fc81c886cc24a1e", "48aa05bb0a4561fa", "c2bfe2d50fa3a6c5"],
  "diff-export-head": ["5d29c412f8eb7a81", "9c935e865ceee33c", "a0d3b8a69cb99f32"],
  "diff-rename-base": ["91914401c85b3e45", "c0eb7ea5bad35329", "2a58638f769b631c"],
  "diff-rename-head": ["a53ced415c16a067", "ecee12699249acfa", "eae6dd240d0a5018"],
  "env-base-heuristic": ["a216e46368f855ac", "73491fd94efdfefc", "7f66af5403b0ff2f"],
  "env-example-prefix": ["d23a8bcad9c46467", "1c9aaea04b4e77af", "9eb0739f05c9269e"],
  "env-fallback": ["a84e4268734179e1", "5dfa56295720a536", "357b2a81931ede06"],
  "express-basic": ["150630b64739a03b", "a2501be7e8df0957", "1690776ab8c727e7"],
  "express-class-app": ["cea90d7538203382", "877fd0d58e60eca2", "f6d61bbeb918eeb3"],
  "express-folder-routers": ["0e884762784a4c80", "160f20f42f2f1633", "a63dd2a977adfdfc"],
  "express-inline-calls": ["af8ea7899af75629", "d547b6065764721e", "b8f730cab1b6a8c7"],
  "express-nested-routers": ["4e1615e0d7a29102", "8d20ee57d890d141", "11cd55aa40b3f637"],
  "express-require-router": ["3fdc7295430a17f8", "6344169ae6a4f83e", "dde1a0ab75eff970"],
  "external-sdk": ["2482ec3f82eeabad", "3acd20df34c01c3d", "d7e32a1c0ac3281c"],
  "fake-secrets": ["2b1e07e08b9a6c57", "8be4b2600775eaee", "cf911a93a59b2b14"],
  "fetch-event-source": ["d60123db4349f84a", "3862fd0ef8c3346a", "98116eede4410257"],
  "fetch-template-literal": ["8b80d7390797ba19", "248e377451753beb", "261682dcd8866049"],
  "fixed-url-helpers": ["ab7626f2e1d493e9", "03409237b6bb3e26", "2c08a0fb3fc72402"],
  "guarded-getter-base": ["0ca0f5092bc23c3a", "b00024c3101b8d65", "1e2aaa207af7451d"],
  "infra-test-folders": ["789ce3712ac34461", "823de049e0657bce", "8e4485f276b1629a"],
  "js-global-assignment": ["18b60ddacf92a70b", "855baae653ff2dc8", "bcde91a2c1772632"],
  "ky-client": ["98b488d4045dd56e", "a36d5c046e900109", "a2a2f4377183f742"],
  "let-callback-base": ["2e0bb56d3daa8b06", "ae904f6077fdf0f0", "f048f61054d8fa00"],
  "let-query-urls": ["8a7b0fa56e0ca90e", "2cb98638918479b5", "4b7a3c5b789f5ec7"],
  "local-helpers": ["afad3ccf07a92c1e", "d662c1ba2f987fe3", "9c81dbd32a7555f3"],
  "nested-config": ["e09cd135f6f7eb33", "8e28e41695e97ec5", "19d5cf5eaebc5005"],
  "next-app-router": ["1c1d14b0ef9ef9d9", "aa20499eb0543432", "51837647f6c6633e"],
  "next-connect": ["e3491958e79cd2ff", "55cdbe3076562dd7", "92e18284d06069a5"],
  "next-method-exclusions": ["fa1a9684081bccc7", "99edf2121fa9bee3", "f3c616510a54c58a"],
  "next-pages-api": ["cfc5e40c69391f0d", "7a84135e11ca8c0f", "5adb677acbeb0974"],
  "next-rewrites": ["68eb8d3f9dde56f4", "14411ee22011c780", "beff95d9a37ba667"],
  "next-wrapped-handler": ["36fc8392cef8bf8b", "37b409dd887d0746", "719a1bdfad06894f"],
  "next-server-actions": ["5588e49fb41c26d2", "08f497552460fb40", "bbab3795796925b1"],
  "no-tsconfig": ["ca64d1e9051263e9", "69804ff099267024", "df35ae81cb864468"],
  "nx-standalone": ["f9eb54ec96c60e39", "c4098e6148075489", "51df016de5d49fcb"],
  "object-client": ["e43a79465232523c", "b88b0861a65ae784", "88fe59317e24fda9"],
  "ofetch-client": ["cb45e31a81e51089", "b5fe0e1f4f661b89", "c9f54236cf59e4f2"],
  "origin-parameters": ["20ff6ccdd55aabaf", "cc2b87b7af578d24", "fd4b584615921b55"],
  "page-evaluate": ["fecae431be1d8f8e", "c1ea808db3ab2558", "d829e333453bd9ff"],
  "param-default-base": ["72532dff16fc9f8b", "f23067cf0a03554b", "bed427a83db53249"],
  "pnpm-monorepo": ["77e486ee1e387fd6", "7fc2768ddaedca19", "54850212b037364c"],
  "prisma-relations": ["fa788ac8d8cf3cce", "2f9ca2e017f04955", "686703b2cc019fb1"],
  "query-string-url": ["767844427bea68f8", "0641057d82a48fa4", "dc656c29a0569cb8"],
  "queues-bullmq": ["171ff8834dc5fe07", "1da2d0e97f6b2736", "a82cb33a1ba7a479"],
  "rest-method-spread": ["f008eec1e40d9195", "cd1ea43f651d9d58", "b103f50848c41649"],
  "url-builders": ["bfe36221b674891f", "c8da918990bf46d9", "16b4a396e095f42a"],
  "rtk-query": ["616b4c69c6eed7d4", "be82de0bb830a121", "51a3a9f13d58db6b"],
  "shop-demo": ["a293bcabb8929d22", "d5cbf1bed672075b", "24c3b4e9fa0d57ac"],
  "sibling-apps": ["661d856493c7cb37", "fd9db09229cd509d", "3397c2b738f0e5c3"],
  "shared-condition-method": ["fad80a14175ff65c", "d4e81c03f11340c5", "b70b420f254fe0c7"],
  "component-props": ["17d523778381f76d", "e9f24134fa7444ab", "9505d4c714688142"],
  "spread-chain-method": ["5a64ecc9b7c65ba6", "d8b69aef4fc42d99", "0caa62e676a73984"],
  "static-member-base": ["528a2f24dabb646c", "c0c0087f23e66c95", "41c3ebbc26f6cb05"],
  "swr-fetchers": ["bba1e337e7b53ccd", "694d35429918cdd4", "8f4ab8aea9ed9036"],
  "syntax-error": ["55396ca32388bd0f", "9cb7f0340d7cb270", "7b0e096375125e04"],
  "tanstack-query-key": ["ce2f1fe99c5ed702", "8347e6264b3b78cd", "3ca62f021db8f439"],
  "sdk-branches": ["37d69490bbd1bc47", "820aef3ba1e97fc8", "826b68ee9c990ed0"],
  "typed-sdk-base": ["d86565c2f8cc02b9", "c340edb86ac4a278", "29179be6a0362eea"],
  "url-alternatives": ["6cbdfe701f1334a7", "db8ab97b3b62d5e5", "97cd61834becbd45"],
  "vite-proxy": ["15ba3d02005de3a2", "57a83cf2e36f652f", "7f1dc03c6619878c"],
  "workspace-root-files": ["fdbc469bea2d70c7", "0e720004c4d99d39", "6b8780fa3237d923"],
  "wrapper-chain": ["f249726542aa0a4d", "0c40730082dcefd8", "68c772d30e5c1f6a"],
  "wrapper-fetch": ["4681a4e560c54da0", "c69fa9fa49ddbc87", "1de9141ac1810a27"],
};

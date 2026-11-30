/**
 * URL expression normalizer (M2.2, DESIGN.md §7.2): turns the URL and `baseURL` expressions
 * of an {@link HttpCallSite} into a {@link UrlPattern} (a base plus path segments made of
 * literal text and holes) for the route matcher (M2.4), or into `DYNAMIC_URL` with a
 * readable detail. Nothing is evaluated by running code: values are read from the syntax and
 * the checker, and anything else becomes a hole.
 *
 * Works in two layers, so the second can be tested without TypeScript:
 * 1. `parts()` evaluates an expression to a flat list of {@link UrlPart}s.
 * 2. {@link toUrlPattern} reads that list as a URL: base, segments, query stripped.
 *
 * Expressions handled:
 * - String literals, no-substitution templates, and numeric literals.
 * - Template literals and `+` concatenation, part by part.
 * - Identifiers holding a `const` (same module, imported, or from a workspace package via
 *   the shared resolver, at that import's confidence), properties of const object literals
 *   (`API.users`, `API["users"]`), string enum members, and otherwise any identifier or
 *   property whose type is a single string or number literal (`declare const X: "/api"`).
 * - Env vars: `process.env.X`, `process.env["X"]`, `import.meta.env.X`, and
 *   `const { X } = process.env`. `env ?? fallback` and `env || fallback` read as the env var
 *   carrying the fallback's parts (ADR-0158): at the start of a URL, a literal fallback URL or
 *   root-relative path adds its path after the env base (`?? "http://localhost:4000/api/v1"`
 *   ⇒ `{env:X}/api/v1/…`) and records its host, or that it's root-relative (ADR-0310), and
 *   how many segments it added (which a set env var replaces, M9.1a3); later on, a fallback
 *   of text and holes takes
 *   the env var's place (`/api/${process.env.V || "v1"}` ⇒ `/api/v1`). `process` is the
 *   global unless the repo declares it; a JS file's `process.env.NODE_ENV = "test"` doesn't
 *   (ADR-0211), and the same goes for `window`, `location`, `URL`, and `String`.
 * - `window.location.origin` (also `location`, `self.location`, `globalThis.location`,
 *   `document.location`): the page's own origin, so the URL is root-relative. So is that
 *   origin spelled out, `location.protocol + "//" + location.host` or
 *   `${location.protocol}//${location.host}` at a template's start (M12.1c, ADR-0305);
 *   `location.hostname` drops the port, so with it the URL starts with a hole.
 * - A trailing-slash trim, `x.replace(/\/+$/, "")` (also `/\/*$/` and `/\/$/`, each maybe
 *   with `g`, and `''` or an empty template; M12.1a, ADR-0303): `x`'s parts with the slashes
 *   removed from its literal end (all, or the last one for `/\/$/`), or from the end of an env
 *   var's fallback there. Any other `.replace` is a hole.
 * - `qs.stringifyUrl({ url, query })` with `qs` the `query-string` package's default or
 *   namespace import (M12.1e1, ADR-0307): the package returns `url` with the query merged in
 *   before any `#`, so it reads as `url`'s parts and a `?`. Text appended to the result is
 *   read as query, as it is whenever the query isn't empty. A named import, another package's
 *   `stringifyUrl`, `require("query-string")`, and a first argument that isn't an object
 *   literal with a readable `url` (a variable, a spread that may supply it) are holes.
 * - `new URL(url, base?)`, `.href`, `.toString()`, and `String(x)`. A relative `url` is
 *   resolved with WHATWG rules when both sides are literal; a root-relative `url` (`/x`)
 *   keeps only the base's origin, which may be an env var or `location.origin`. A site the
 *   collector marks `moduleFile` (`new URL("./font.ttf", import.meta.url)`, M9.1a4) is
 *   `NO_MATCHING_ROUTE` ({@link MODULE_FILE_DETAIL}); otherwise `import.meta.url` is a hole.
 *   A site the collector marks `pageFunction` (inside Playwright's `page.evaluate(fn)`, M12.3c)
 *   whose URL comes out root- or page-relative is `DYNAMIC_URL`: the page it runs in has an
 *   origin the code doesn't give (ADR-0326). An absolute URL there is read as anywhere else.
 * - A ternary, and a local `let` read where several values may reach it (`lets.ts`): one
 *   value when every option normalizes to the same parts, their shared start and a hole
 *   when they agree up to a literal `?`, else a hole; `alternatives()` instead gives one URL
 *   per option (M5A.3h, ADR-0166), so `cond ? "/a" : "/b"` is two requests, and
 *   `/x${page ? "?page=" + page : ""}` is one.
 * - A `let` extended by `url += v;` (M5C.10e, ADR-0166's amendment) when the append is in the
 *   query: `v` starts with `?` or `&`, or `url` already holds a literal `?`
 *   (`url += \`?${qs}\``, `url += "&page=" + n`). Any other `+=` (`url += "/" + id`) is a hole.
 * - axios `baseURL` + URL combined the way axios does: an absolute URL ignores the base;
 *   otherwise one `/` joins them. An ofetch `baseURL` (`baseJoin: "withBase"`, M5C.3c) joins
 *   the same way, except that a URL already starting with the base is left alone (ufo's
 *   `withBase`), decided only when the base is one literal and the URL starts with text.
 *   ky's bases (M5C.3e): ky 2's `prefix` and ky 1's `prefixUrl` join as axios's, except that
 *   under `prefixUrl` a URL starting with `/` is `DYNAMIC_URL` (ky throws on it); ky 2's
 *   `baseUrl` resolves the URL against it (`resolveKyBaseUrl`).
 * - Calls of repo string builders (M5C.7d, ADR-0032's amendment): a function whose body
 *   returns one template, string, or `+` concatenation (`(id) => \`${API}/users/${id}\``) is
 *   read at the call with its parameters bound to the call's arguments (read where the call
 *   is; a missing one takes the parameter's default). The callee may be a function
 *   declaration, a `const` holding a function, a const object literal's property or method
 *   (`urls.files(id)`, `urls["files"](id)`), or a `const` holding React's `useCallback(fn, deps)`
 *   (`fn`) or `useMemo(() => fn, deps)` (`fn`), the hooks imported from `react` (React's docs:
 *   both give back that function). Builders calling builders are read too, within
 *   {@link MAX_HOPS} and {@link MAX_STEPS}. A guarded getter, `if (!x) throw …; return x;`
 *   (M12.3b, ADR-0325), is read as a builder returning `x`, whose guard `lets.ts` uses.
 * - `this.<field>` in a class's instance member when the class writes the field once, in its
 *   initializer or a top-level constructor statement, and nothing else may (`fields.ts`,
 *   M9.1a7a, ADR-0253): the value written, read at `heuristic` (`this.endpoint =
 *   \`http://127.0.0.1:${port()}\`` ⇒ `http://127.0.0.1:{}`). With no such write, a
 *   parameter property's default when every `new` of the class leaves that argument out
 *   (`constructor(private baseURL = "/api/notes")`, M12.1d, ADR-0306), at `heuristic` too.
 * - Static and object members (`fields.ts`, M9.1a7b, ADR-0254), at `heuristic`: a static
 *   field's initializer (`this.CATALOG_URL`, `Finder.remoteUrl`); a static getter's or a
 *   `#private` getter's body read as a string builder (`EmbeddedLemonadeEngine.baseUrl`); a
 *   call of a static or `#private` method read as a builder call (`Engine.openaiBasePath()`,
 *   `this.#getBaseUrl()`), whose calls before its `return` (`this.#log(…);`) are passed over;
 *   and `this.<name>` in a method of a variable's object literal, read as that literal's own
 *   property (`CommunityHub`'s `this.apiBase`).
 *
 * URL rules (DESIGN.md §7.2):
 * - A literal origin (`https://api.example.com`) becomes a `host` base; scheme and host are
 *   lowercased, and credentials (`user:pass@`) are dropped. A hole in the host before any `:`
 *   is `DYNAMIC_URL`; one in the port is kept as `{}` in the host text, and one in a password
 *   is dropped with it. A second hole right after the port's may hold the path, so the URL
 *   is `DYNAMIC_URL` too (M9.1a7a).
 * - An env var is a base only at the very start of the URL; elsewhere it is a hole, unless
 *   its fallback is text and holes.
 * - Query strings and fragments are dropped at the first literal `?` or `#`.
 * - Empty segments (trailing and doubled slashes) are dropped.
 * - A URL that starts with a hole, or whose path (on a non-`host` base) is only holes, is
 *   `DYNAMIC_URL`: there is nothing to match it on.
 *
 * Parameters (M2.3): an identifier parameter is a hole marked `param`. While inlining a
 * wrapper call (`normalize(site, bindings)`), a bound parameter reads the caller's argument
 * in the caller's scope (with the caller's own bindings when it is a wrapper being inlined
 * too, `ParameterBindings.outer`, M5C.7f), and a URL or `baseURL` that still starts with an
 * unbound parameter is `WRAPPER_DEPTH` rather than `DYNAMIC_URL`. Only a parameter in the
 * URL's leading part makes a function a wrapper ({@link leadingHoles}, M5A.3j), read on each
 * path through the URL's ternaries and `let` values (M5C.10a), so a parameter that only picks
 * a branch, or fills a later hole of one, doesn't, nor one that only fills a literal origin's
 * host or port ({@link originHoles}, M5C.10b). While inlining, a ternary whose condition
 * is a bound parameter (maybe behind `!`) takes only the branch its value settles: a missing
 * argument is falsy, a literal (or a literal or nullish type) is what it is; any other
 * condition keeps both. See `wrappers.ts`.
 *
 * Props and options (M12.1e6, ADR-0312): in a React function component or hook (a function
 * named, or assigned to a name, that is capitalized or `use` then a capital, React's naming
 * contract), a property of an identifier parameter (`props.x`, not `.href`), or a property
 * destructured from one in the parameter (`({ x })`, `({ y: x = "/d" })`) or by a `const`
 * (`const { x } = props`), reads that parameter: unbound, a `param`
 * hole, so the function is a wrapper when it leads the URL; bound, the argument's property `x`
 * (an object literal's, an element's attributes, `jsxAttribute`, a const object's, or a prop of
 * the caller's own parameter passed on whole), read in the caller's scope, or the binding's
 * default when the argument certainly lacks it. A spread that may set it, or any other
 * argument, is a hole. A ternary on a prop keeps both branches. Any other function's object
 * parameter reads as before (a hole). An unbound parameter or prop before `||` or `??` keeps
 * its own hole, so one only in the query (`?q=${q || ""}`) isn't leading.
 *
 * TanStack Query's key in a function's context (M5C.3f, ADR-0196's amendment): `queryKey`
 * destructured from a parameter (`({ queryKey })`, also its elements `({ queryKey: [url] })`),
 * `ctx.queryKey` on an identifier parameter, and an element at a literal index of either
 * (`queryKey[0]`) read that parameter: unbound, a `param` hole; bound (to the options object a
 * hook passes, `wrappers.ts`), that object's `queryKey` property and its array literal's element,
 * read in the caller's scope. Only the property named `queryKey` is followed through a pattern.
 *
 * Not handled (each becomes a hole, so usually `DYNAMIC_URL`):
 * - Class and object members `fields.ts` can't prove hold one value: an instance field not
 *   written once, public instance methods and getters (a subclass may override them), and
 *   the other forms its comment lists.
 * - A `+=` that may change the path (`url += "/" + id`, `url += suffix()` before any `?`),
 *   though `url = url + "/" + id` is read (ADR-0166).
 * - `var` variables, `let`s `lets.ts` can't follow, nested, array, and rest patterns in
 *   parameters (other than a context's `queryKey` elements), a property of a property
 *   (`props.api.path`), a string builder's destructured parameters,
 *   `queryKey.join("/")`, a key element read at a computed index, array
 *   `.join()`, `.concat()`, `path.join`, `URLSearchParams` built into the path.
 * - Results of functions that aren't string builders: a body doing anything before its
 *   `return` (`const p = …; return p;`), returning something else (`base.replace(…)`, a
 *   ternary, another call), async or generator functions, rest or destructured parameters,
 *   `let`/`var` functions, public instance methods, functions from packages, and a call with a spread
 *   argument. A builder from a hook-like function that isn't React's (`useCallback` imported
 *   from elsewhere) isn't followed either.
 * - Mutating a `URL` after creation (`u.pathname = …`) and relative `new URL()` URLs whose
 *   base isn't literal (the base's path is unknown).
 * - An env var inside the host (`https://${process.env.HOST}/x`).
 * - A hole that holds a `?` (`/search${qs}`) or several segments; the matcher treats a hole
 *   as part of one segment.
 * - ofetch's `withBase` check against a base that isn't one literal (an env var), or a URL
 *   whose leading text is only part of the base before a hole (`/a${x}` on `/api`): joined as
 *   axios would. ufo's protocol-relative URLs (`//host/x`) and `./`/`../` segments likewise.
 * - ky: an absolute URL under a `prefix` or `prefixUrl` stands alone (ky would glue it on), and
 *   a `baseUrl` with a `?` or `#`, or a relative URL starting with `.`, `?`, or `#`, under it
 *   (a hole). ky 1 adds one `/` without trimming the prefix's own slashes; joined as axios's.
 */
import ts from "typescript";
import type { Confidence, UrlSegment } from "@gitinside/schema";
import type { SymbolResolver } from "./calls.js";
import type { BaseJoin, HttpCallSite, HttpClient } from "./http.js";
import type { ServiceProgram } from "./program.js";
import { createFieldReader, thisAccess, type MemberAccess } from "./fields.js";
import { guardedGetterReturn, letValues } from "./lets.js";
import { isJsExpando, propertyName, unwrap } from "./symbols.js";
import {
  createValueReader,
  isConst,
  jsxAttribute,
  MAX_HOPS,
  objectProperty,
  ownProperty,
  weaker,
  type ConfigValue,
  type ProgramExpression,
} from "./values.js";

/** More parts than this (from repeated concatenation) collapse to one hole. */
const MAX_PARTS = 256;

/** More literal text than this (characters) collapses to one hole. */
const MAX_TEXT = 2048;

/**
 * Expressions one `parts()`/`normalize()` call may visit. Consts that repeat each other
 * (`a1 = a0 + a0`, `a2 = a1 + a1`, …) grow exponentially; past the budget the URL is
 * `DYNAMIC_URL` with {@link DYNAMIC_URL_DETAIL}`.tooComplex`.
 */
const MAX_STEPS = 10_000;

/**
 * Paths {@link UrlNormalizer.alternatives} follows for one site (one per combination of
 * ternary branches and `let` values). Past this, alternatives that differ become a hole.
 */
export const MAX_PATHS = 8;

/** One piece of a URL value. */
export type UrlPart =
  | { kind: "text"; text: string }
  /**
   * A value only known at runtime. `param` marks a function parameter nothing is bound to,
   * which a caller of a wrapper could supply (M2.3).
   */
  | {
      kind: "hole";
      param?: true;
      /** The value was too large or too complex to read (see {@link MAX_STEPS}). */
      overflow?: true;
    }
  /**
   * An environment variable, by name, with the parts of the fallback the code gives it
   * (`process.env.X ?? "http://localhost:4000/api"`), if any (ADR-0158).
   */
  | { kind: "env"; name: string; fallback?: UrlPart[] }
  /** The page's own origin (`window.location.origin`). */
  | { kind: "origin" };

/** A path segment and its pieces, defined with the route grammar in the schema (ADR-0087). */
export type { UrlSegment, UrlSegmentPart } from "@gitinside/schema";

/** What the path is relative to. */
export type UrlBase =
  /** Root-relative (`/api/x`): the calling page's own origin. */
  | { kind: "path" }
  /** Relative to the current page's folder (`api/x`). */
  | { kind: "page" }
  /** A literal origin. `scheme` is `null` for protocol-relative URLs (`//cdn.x.com`). */
  | { kind: "host"; scheme: string | null; host: string }
  /**
   * An origin read from an environment variable. `fallbackHost` is the host (and port) of a
   * literal fallback URL in the code, which says whether the default points at this machine.
   * `fallbackSegments` counts the leading segments that are the fallback's path
   * (`API_BASE || "/api"` ⇒ 1): a set env var replaces them, so an example env file's path
   * goes in their place (ADR-0202's M9.1a3 amendment). Absent when there are none, or when
   * the next text glues onto them (`/api` + `-v2/x`). `fallbackRoot` is set when the fallback
   * is a root-relative path with no hole (`VITE_AUTH_BASE || "/auth"`): unset, the request
   * goes to the page's own origin (ADR-0310).
   */
  | {
      kind: "env";
      name: string;
      fallbackHost?: string;
      fallbackRoot?: true;
      fallbackSegments?: number;
    };

/** A normalized URL: a base and its path segments. */
export interface UrlPattern {
  base: UrlBase;
  segments: UrlSegment[];
}

/**
 * What a detail calls the base a site's URL is joined to (M12.1c): the client's own option,
 * so an RTK Query endpoint's base isn't called "the axios baseURL". ky's `ky` is for a site
 * whose prefixUrl, prefix, or baseUrl can't be told apart (one of them unreadable).
 */
export const BASE_NAME = {
  axios: "the axios baseURL",
  ofetch: "the ofetch baseURL",
  ky: "the ky prefixUrl, prefix, or baseUrl",
  kyPrefixUrl: "the ky prefixUrl",
  kyPrefix: "the ky prefix",
  kyBaseUrl: "the ky baseUrl",
  fetch: "the fetchBaseQuery baseUrl",
} as const;

export type BaseName = (typeof BASE_NAME)[keyof typeof BASE_NAME];

/**
 * The name of a site's base: by its client (a `fetch` with a base is RTK Query's
 * `fetchBaseQuery`), and for ky by the option that set it. A site without a client (an axios
 * config read while inlining a wrapper) is axios's.
 */
export function baseName(site: { client?: HttpClient; baseJoin?: BaseJoin }): BaseName {
  if (site.client !== "ky") return BASE_NAME[site.client ?? "axios"];
  return site.baseJoin === undefined || site.baseJoin === "withBase"
    ? BASE_NAME.ky
    : BASE_NAME[site.baseJoin];
}

/** Why a URL is `DYNAMIC_URL` because of its base, in words shown to the user. */
export const BASE_DETAIL = {
  unreadable: (name: BaseName) => `${name} can't be read statically` as const,
  leadingHole: (name: BaseName) => `${name} starts with a value only known at runtime` as const,
};

/** Why a URL is `DYNAMIC_URL`, in words shown to the user (base details: {@link BASE_DETAIL}). */
export const DYNAMIC_URL_DETAIL = {
  url: "the URL can't be read statically",
  leadingHole: "the URL starts with a value only known at runtime",
  host: "the host is only known at runtime",
  onlyHoles: "every path segment is only known at runtime",
  emptyHost: "the URL has an empty host",
  tooComplex: "the URL is too large or too complex to read statically",
  hookKey: "the SWR key is an array, which the fetcher may take whole or spread",
  rtkBaseQuery:
    "the RTK Query baseQuery isn't fetchBaseQuery or a function passing its arguments on to one, so it isn't followed",
  kyBases: "more than one of ky's prefixUrl, prefix, and baseUrl is set, which isn't followed",
  kyPrefixUrlSlash: "ky refuses a URL starting with / under a prefixUrl, so this request fails",
  sdkBase: "the SDK client's base URL can't be read statically",
  sdkBaseLeadingHole: "the SDK client's base URL starts with a value only known at runtime",
  sdkPath: "the SDK method's request path isn't known, so its base URL isn't matched to a route",
  sdkBaseUnseen: "the SDK client is known only by its type, so its base URL isn't known",
  sdkBaseBranches: "the SDK client is built with different base URLs on different branches",
  pageFunction:
    "the request is relative and runs in a browser page through evaluate(), whose origin the code doesn't give",
} as const;

export type DynamicUrlDetail =
  | (typeof DYNAMIC_URL_DETAIL)[keyof typeof DYNAMIC_URL_DETAIL]
  | ReturnType<(typeof BASE_DETAIL)[keyof typeof BASE_DETAIL]>;

/**
 * Why a URL is `WRAPPER_DEPTH`, in words shown to the user. The first two (and
 * {@link wrapperDepthBase}) are also what a wrapper over wrappers (M5C.7f) shows when nothing
 * calls it.
 */
export const WRAPPER_DEPTH_DETAIL = {
  url: "the URL starts with a parameter of the calling function, and no call to that function was followed",
  config:
    "the axios config is a parameter of the calling function, and no call to that function was followed",
  inner:
    "the URL's leading part is a parameter of a function inside the wrapper, a wrapper more than one call deep",
  chain:
    "the URL's leading part is a parameter of the calling function, a wrapper more than three calls deep",
} as const;

/** Why a URL is `WRAPPER_DEPTH` because its base starts with an unbound parameter. */
export const wrapperDepthBase = (name: BaseName) =>
  `${name} starts with a parameter of the calling function, and no call to that function was followed` as const;

export type WrapperDepthDetail =
  | (typeof WRAPPER_DEPTH_DETAIL)[keyof typeof WRAPPER_DEPTH_DETAIL]
  | ReturnType<typeof wrapperDepthBase>;

/**
 * Why a site marked `moduleFile` (`new URL("<relative>", import.meta.url)`, M9.1a4, ADR-0251) is
 * `NO_MATCHING_ROUTE`: its URL is known, and it's a file, not a route.
 */
export const MODULE_FILE_DETAIL =
  "the URL is a file next to the module (new URL(path, import.meta.url)), which no route serves";

/** The outcome of normalizing one call site's URL. */
export type NormalizedUrl =
  | {
      resolved: true;
      pattern: UrlPattern;
      /** {@link formatUrlPattern} of the pattern. */
      text: string;
      /** `exact`, or the weaker confidence of a workspace import a value came through. */
      confidence: Confidence;
    }
  | { resolved: false; reason: "DYNAMIC_URL"; detail: DynamicUrlDetail }
  | { resolved: false; reason: "WRAPPER_DEPTH"; detail: WrapperDepthDetail }
  | { resolved: false; reason: "NO_MATCHING_ROUTE"; detail: typeof MODULE_FILE_DETAIL };

/**
 * Values bound to a wrapper's parameters while inlining one call to it (M2.3): the caller's
 * argument or the parameter's default, `undefined` when neither is readable. `outer` holds
 * the caller's own bindings when the caller is a wrapper being inlined too (M5C.7f): the
 * arguments are read with those, else with none. `missing` holds the parameters with no
 * argument and no default, `undefined` at runtime (M5C.10a: a ternary on one is falsy).
 */
export type ParameterBindings = ReadonlyMap<
  ts.ParameterDeclaration,
  ProgramExpression | undefined
> & {
  readonly outer?: ParameterBindings;
  readonly missing?: ReadonlySet<ts.ParameterDeclaration>;
};

/**
 * One call of a string builder being read (M5C.7d): the builder's parameters bound to the
 * call's arguments (`undefined` when missing), and the builder call the arguments sit in.
 */
interface BuilderFrame {
  args: ReadonlyMap<ts.ParameterDeclaration, ProgramExpression | undefined>;
  outer: BuilderFrame | undefined;
}

/** A repo function a call reaches, with the program that understands it. */
interface FoundFunction {
  sp: ServiceProgram;
  fn: ts.FunctionLikeDeclaration;
  confidence: Confidence;
}

/** The React hooks whose result is a function the code gives them (React's documented API). */
const REACT_HOOKS: ReadonlySet<string> = new Set(["useCallback", "useMemo"]);

/** The expression a function returns: its expression body, or a body of one `return`. */
function returnedExpression(fn: ts.FunctionLikeDeclaration): ts.Expression | undefined {
  const body = fn.body;
  if (!body) return undefined;
  if (!ts.isBlock(body)) return body;
  const [only] = body.statements;
  return body.statements.length === 1 && only && ts.isReturnStatement(only)
    ? only.expression
    : undefined;
}

/**
 * What a class method or getter returns (M9.1a7b): {@link returnedExpression}, or a block
 * whose statements before its last, a `return`, are only calls (`this.#log(…);`), which can't
 * rebind anything the returned expression reads.
 */
function memberReturn(fn: ts.FunctionLikeDeclaration): ts.Expression | undefined {
  const body = fn.body;
  if (!body || !ts.isBlock(body)) return returnedExpression(fn);
  const last = body.statements.at(-1);
  const calls = body.statements
    .slice(0, -1)
    .every((s) => ts.isExpressionStatement(s) && ts.isCallExpression(unwrap(s.expression)));
  return last && ts.isReturnStatement(last) && calls ? last.expression : undefined;
}

/**
 * What a string builder returns (M5C.7d): a function, not async or a generator, with only
 * plain identifier parameters, whose body returns one template, string, or `+` concatenation.
 * A class method or getter may make calls first ({@link memberReturn}). A guarded getter's
 * returned identifier counts too (M12.3b, `guardedGetterReturn`).
 */
function builderBody(fn: ts.FunctionLikeDeclaration): ts.Expression | undefined {
  if (fn.asteriskToken || (ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async) !== 0) {
    return undefined;
  }
  if (fn.parameters.some((p) => p.dotDotDotToken || !ts.isIdentifier(p.name))) return undefined;
  // A getter that throws on an empty value, then returns it (M12.3b, `lets.ts`).
  const guarded = guardedGetterReturn(fn);
  if (guarded) return guarded;
  const value = ts.isClassLike(fn.parent) ? memberReturn(fn) : returnedExpression(fn);
  const e = value && unwrap(value);
  if (!e) return undefined;
  const builds =
    ts.isTemplateExpression(e) ||
    ts.isStringLiteralLike(e) ||
    (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken);
  return builds ? e : undefined;
}

const HOLE: UrlPart = { kind: "hole" };
const OVERFLOW_HOLE: UrlPart = { kind: "hole", overflow: true };
const text = (value: string): UrlPart => ({ kind: "text", text: value });

/**
 * The regex literals {@link trailingSlashTrim} reads, each with whether it removes every
 * trailing slash (`/\/+$/`) or only the last one (`/\/$/`). Only `g` may follow: it changes
 * nothing for a pattern anchored at the end, while `m` would also match before a line break.
 */
const TRAILING_SLASH_PATTERNS: ReadonlyMap<string, boolean> = new Map([
  ["/\\/+$/", true],
  ["/\\/+$/g", true],
  ["/\\/*$/", true],
  ["/\\/*$/g", true],
  ["/\\/$/", false],
  ["/\\/$/g", false],
]);

/**
 * `value.replace(/\/+$/, "")` and its close spellings (M12.1a, ADR-0303): the value trimmed and
 * whether every trailing slash goes. Undefined for any other call, including another pattern,
 * a non-empty replacement, a third argument, or `?.`.
 */
function trailingSlashTrim(
  e: ts.CallExpression,
): { value: ts.Expression; all: boolean } | undefined {
  const callee = unwrap(e.expression);
  if (e.questionDotToken || e.arguments.length !== 2) return undefined;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return undefined;
  if (callee.name.text !== "replace") return undefined;
  const [pattern, replacement] = e.arguments.map(unwrap);
  if (!pattern || !ts.isRegularExpressionLiteral(pattern)) return undefined;
  const all = TRAILING_SLASH_PATTERNS.get(pattern.text);
  if (all === undefined) return undefined;
  if (!replacement || !ts.isStringLiteralLike(replacement) || replacement.text !== "") {
    return undefined;
  }
  return { value: callee.expression, all };
}

/**
 * `parts` with its trailing slashes removed (every one, or only the last): from the literal
 * text at the end, and from an env var's fallback there. A hole or env value at the end is
 * left as it is: its own slashes are unknown, and the matcher drops empty segments anyway.
 */
function trimTrailingSlashes(parts: readonly UrlPart[], all: boolean): UrlPart[] {
  const out = [...parts];
  for (let last = out.at(-1); last !== undefined; last = out.at(-1)) {
    if (last.kind === "env" && last.fallback !== undefined) {
      out[out.length - 1] = { ...last, fallback: trimTrailingSlashes(last.fallback, all) };
      return out;
    }
    if (last.kind !== "text") return out;
    const kept = all ? last.text.replace(/\/+$/, "") : last.text.replace(/\/$/, "");
    const removed = last.text.length - kept.length;
    if (kept === "") out.pop();
    else out[out.length - 1] = text(kept);
    // Stop at the first part that still ends in text, or once the one slash is gone.
    if (kept !== "" || (!all && removed > 0)) return out;
  }
  return out;
}

/** `scheme://` or `//` at the start of a URL (axios's `isAbsoluteURL`). */
const ABSOLUTE = /^([a-z][a-z\d+\-.]*:)?\/\//i;

/** A literal origin at the start of a URL. */
const ORIGIN = /^[a-z][a-z\d+\-.]*:\/\/[^/?#]*/i;

/**
 * Join adjacent text parts and drop empty ones. Returns a single hole past {@link MAX_PARTS}
 * parts or {@link MAX_TEXT} characters of text.
 */
export function mergeParts(parts: readonly UrlPart[]): UrlPart[] {
  const out: UrlPart[] = [];
  let length = 0;
  for (const part of parts) {
    if (part.kind === "text") {
      if (part.text === "") continue;
      length += part.text.length;
      if (length > MAX_TEXT) return [OVERFLOW_HOLE];
      const last = out[out.length - 1];
      if (last?.kind === "text") {
        out[out.length - 1] = text(last.text + part.text);
        continue;
      }
    }
    out.push(part);
  }
  return out.length > MAX_PARTS ? [OVERFLOW_HOLE] : out;
}

/** True when a literal `?` has started the query somewhere in the parts. */
const hasQuery = (parts: readonly UrlPart[]): boolean =>
  parts.some((p) => p.kind === "text" && p.text.includes("?"));

/** The longest start two strings share. */
function sharedStart(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(0, i);
}

/**
 * Options that agree up to and including a literal `?`, so they differ only in the query
 * (M5C.10e): that shared start, then a hole. `undefined` when they differ before any `?`.
 */
function queryStart(options: readonly UrlPart[][]): UrlPart[] | undefined {
  const [head, ...rest] = options.map((p) => mergeParts(p));
  if (!head) return undefined;
  const out: UrlPart[] = [];
  for (const [i, part] of head.entries()) {
    const key = JSON.stringify(part);
    if (rest.every((l) => JSON.stringify(l[i]) === key)) {
      out.push(part);
      if (hasQuery([part])) return [...out, HOLE];
      continue;
    }
    // The first part that differs: the texts' shared start, if the `?` is in it.
    if (part.kind !== "text") return undefined;
    let shared = part.text;
    for (const l of rest) {
      const other = l[i];
      if (other?.kind !== "text") return undefined;
      shared = sharedStart(shared, other.text);
    }
    return shared.includes("?") ? [...out, text(shared), HOLE] : undefined;
  }
  return undefined;
}

/** True when merged parts start with `scheme://` or `//`. */
function isAbsolute(parts: readonly UrlPart[]): boolean {
  const first = parts[0];
  return first?.kind === "text" && ABSOLUTE.test(first.text);
}

/** Everything before the first literal `?` or `#`. */
function stripQuery(parts: readonly UrlPart[]): UrlPart[] {
  const out: UrlPart[] = [];
  for (const part of parts) {
    if (part.kind !== "text") {
      out.push(part);
      continue;
    }
    const cut = part.text.search(/[?#]/);
    if (cut === -1) {
      out.push(part);
      continue;
    }
    out.push(text(part.text.slice(0, cut)));
    break;
  }
  return mergeParts(out);
}

/** Split parts (with no base left in them) into non-empty path segments. */
function toSegments(parts: readonly UrlPart[]): UrlSegment[] {
  const segments: UrlSegment[] = [];
  let current: UrlSegment = [];
  const flush = (): void => {
    if (current.length > 0) segments.push(current);
    current = [];
  };
  for (const part of parts) {
    if (part.kind !== "text") {
      current.push({ kind: "hole" });
      continue;
    }
    part.text.split("/").forEach((piece, i) => {
      if (i > 0) flush();
      if (piece !== "") current.push({ kind: "text", text: piece });
    });
  }
  flush();
  return segments;
}

/**
 * An env var or the page origin after the start of a URL: an env var's fallback when it is a
 * path piece of text and holes (`/api/${process.env.VERSION || "v1"}` reads `/api/v1`), else a
 * hole. An absolute (`http://h`) or protocol-relative (`//h`) fallback is a whole URL, not a
 * path piece, so it's a hole too.
 */
function laterPart(part: UrlPart): UrlPart[] {
  if (part.kind === "origin") return [HOLE];
  if (part.kind !== "env") return [part];
  const { fallback } = part;
  if (!fallback?.every((p) => p.kind === "text" || p.kind === "hole")) return [HOLE];
  const [path = ""] = fallback
    .map((p) => (p.kind === "text" ? p.text : "{}"))
    .join("")
    .split(/[?#]/);
  return path.includes("://") || path.startsWith("//") ? [HOLE] : fallback;
}

/**
 * What an env base's fallback adds (ADR-0158): a literal URL or root-relative path
 * (`?? "http://localhost:4000/api/v1"`) gives its path as a prefix and its host, or `root`
 * when it has no host (`|| "/auth"`, ADR-0310). A fallback whose path has a hole, or that
 * isn't such a URL (page-relative `"auth"`), adds nothing.
 */
function envFallback(fallback: readonly UrlPart[] | undefined): {
  prefix: UrlPart[];
  host?: string;
  /** The fallback is a root-relative path: unset, the request goes to the page's origin. */
  root?: true;
} {
  if (fallback === undefined) return { prefix: [] };
  const result = toUrlPattern(fallback);
  if ("detail" in result) return { prefix: [] };
  const { base, segments } = result.pattern;
  if (base.kind !== "host" && base.kind !== "path") return { prefix: [] };
  if (segments.some((segment) => segment.some((p) => p.kind === "hole"))) return { prefix: [] };
  const path = segments.map((segment) => "/" + segmentText(segment)).join("");
  // Keep a trailing slash, so `?? "http://h/api/"` then `"users"` reads `/api/users`.
  const last = stripQuery(fallback).at(-1);
  const slash = last?.kind === "text" && last.text.endsWith("/") ? "/" : "";
  const prefix = path + slash === "" ? [] : [text(path + slash)];
  return base.kind === "host" ? { prefix, host: base.host } : { prefix, root: true };
}

/** A literal segment's text (holes are `{}`). */
const segmentText = (segment: UrlSegment): string =>
  segment.map((p) => (p.kind === "text" ? p.text : "{}")).join("");

/**
 * Read a list of parts as a URL (see the file comment for the rules). Returns the pattern,
 * or the reason it is `DYNAMIC_URL`. Idempotent: `toUrlPattern(patternParts(p))` is `p`.
 */
export function toUrlPattern(
  input: readonly UrlPart[],
): { pattern: UrlPattern } | { detail: DynamicUrlDetail } {
  // An env var or the page origin only counts as a base at the very start.
  const parts = stripQuery(
    mergeParts(mergeParts(input).flatMap((p, i) => (i > 0 ? laterPart(p) : [p]))),
  );
  const first = parts[0];
  if (!first) return { pattern: { base: { kind: "page" }, segments: [] } };
  if (first.kind === "hole") return { detail: DYNAMIC_URL_DETAIL.leadingHole };

  let base: UrlBase;
  let rest: UrlPart[];
  if (first.kind === "env") {
    const { prefix, host, root } = envFallback(first.fallback);
    rest = mergeParts([...prefix, ...parts.slice(1)]);
    // The fallback's own segments, when they come out whole after the rest is joined on.
    const own = toSegments(prefix).length;
    const after = toSegments(parts.slice(1));
    const all = toSegments(rest);
    const whole = own > 0 && JSON.stringify(all.slice(own)) === JSON.stringify(after);
    const envBase: Extract<UrlBase, { kind: "env" }> = { kind: "env", name: first.name };
    if (host !== undefined) envBase.fallbackHost = host;
    if (root) envBase.fallbackRoot = true;
    if (whole) envBase.fallbackSegments = own;
    base = envBase;
  } else if (first.kind === "origin") {
    base = { kind: "path" };
    rest = parts.slice(1);
  } else {
    const absolute = ABSOLUTE.exec(first.text);
    if (absolute) {
      const scheme = absolute[1] ? absolute[1].slice(0, -1).toLowerCase() : null;
      const after = [text(first.text.slice(absolute[0].length)), ...parts.slice(1)];
      let host = "";
      rest = [];
      for (let i = 0; i < after.length; i++) {
        const part = after[i];
        if (!part) continue;
        if (part.kind !== "text") {
          // Only a port may be dynamic; anything earlier makes the host unknown.
          if (!host.includes(":")) return { detail: DYNAMIC_URL_DETAIL.host };
          // A second value right after the port's may hold the path (`${base}${endpoint}` on a
          // `http://127.0.0.1:${port}` base, M9.1a7a): what follows the port is unknown.
          if (host.endsWith("{}")) return { detail: DYNAMIC_URL_DETAIL.onlyHoles };
          host += "{}";
          continue;
        }
        const slash = part.text.indexOf("/");
        if (slash === -1) {
          host += part.text;
          continue;
        }
        host += part.text.slice(0, slash);
        rest = [text(part.text.slice(slash)), ...after.slice(i + 1)];
        break;
      }
      // Credentials (`user:pass@`) are dropped so they never reach the graph.
      host = host.slice(host.lastIndexOf("@") + 1);
      // `https:///x` or `https://user@/x`: no host to name an external node by.
      if (host === "" || host.startsWith(":")) return { detail: DYNAMIC_URL_DETAIL.emptyHost };
      base = { kind: "host", scheme, host: host.toLowerCase() };
    } else {
      base = first.text.startsWith("/") ? { kind: "path" } : { kind: "page" };
      rest = parts;
    }
  }

  const segments = toSegments(rest);
  if (
    base.kind !== "host" &&
    segments.length > 0 &&
    segments.every((segment) => segment.every((p) => p.kind === "hole"))
  ) {
    return { detail: DYNAMIC_URL_DETAIL.onlyHoles };
  }
  return { pattern: { base, segments } };
}

/** The parts a pattern reads back from (the inverse of {@link toUrlPattern}). */
export function patternParts(pattern: UrlPattern): UrlPart[] {
  const out: UrlPart[] = [];
  const { base } = pattern;
  // Segments the env base's fallback gave go back into the fallback (always literal text).
  const fromFallback = base.kind === "env" ? (base.fallbackSegments ?? 0) : 0;
  if (base.kind === "env") {
    const host = base.fallbackHost === undefined ? "" : `//${base.fallbackHost}`;
    const path = pattern.segments
      .slice(0, fromFallback)
      .map((segment) => "/" + segmentText(segment))
      .join("");
    // A root-relative fallback that adds no whole segment reads back as `"/"`, which adds none.
    const fallback = host + path === "" && base.fallbackRoot ? "/" : host + path;
    out.push(
      fallback === ""
        ? { kind: "env", name: base.name }
        : { kind: "env", name: base.name, fallback: [text(fallback)] },
    );
  }
  if (base.kind === "host")
    out.push(text(`${base.scheme === null ? "" : base.scheme + ":"}//${base.host}`));
  pattern.segments.slice(fromFallback).forEach((segment, i) => {
    if (i > 0 || base.kind !== "page") out.push(text("/"));
    for (const p of segment) out.push(p.kind === "text" ? text(p.text) : HOLE);
  });
  if (base.kind === "path" && pattern.segments.length === 0) out.push(text("/"));
  return mergeParts(out);
}

/**
 * A pattern as text: `/api/users/{}`, `{env:API_URL}/orders`, `https://api.example.com/v1`,
 * or `./users` for page-relative URLs. Holes are `{}`.
 */
export function formatUrlPattern(pattern: UrlPattern): string {
  const path = pattern.segments
    .map((segment) => segment.map((p) => (p.kind === "text" ? p.text : "{}")).join(""))
    .join("/");
  const { base } = pattern;
  switch (base.kind) {
    case "path":
      return `/${path}`;
    case "page":
      return `./${path}`;
    case "host":
      return `${base.scheme === null ? "" : base.scheme + ":"}//${base.host}${path ? "/" + path : ""}`;
    case "env":
      return `{env:${base.name}}${path ? "/" + path : ""}`;
  }
}

/** Stands for an env var, the page origin, or a hole while {@link leadingHoles} reads text. */
const VALUE_MARK = "\u0000";

/** A literal origin, or its start, at the start of a URL (`https://h:8080`, `https://`). */
const LEADING_ORIGIN = /^([a-z][a-z\d+\-.]*:)?\/\/[^/?#]*/i;

/** Origin text ending where its host or port may be whole: a letter, a digit, or `]`. */
const HOST_END = /[a-z\d\]]$/i;

/**
 * The parameter holes in a URL's parts that reach its leading part (M5A.3j, ADR-0164): only a
 * parameter there makes a function a wrapper, since EVALUATION.md §1 places a request whose
 * route the function fixes at the function's own call. A parameter hole is leading when no
 * literal `?` or `#` comes before it and it is:
 * - at the start, or right after the base (an env var, the page origin, or a literal origin):
 *   `fetch(url)`, `${API}${path}`, `http://localhost${path}`, `http://${host}${path}`;
 * - glued to the path's text, so the argument brings its own slash: `/api${path}`,
 *   `https://h/v1${endpoint}` (unless its segment already holds a hole: `/c/${id}-${slug}`);
 * - the first path segment: `${API}/${resource}`.
 *
 * A hole after a literal path segment and a `/` (`/posts/${id}`), or in the query, isn't; nor
 * is one that only fills a literal origin (M5C.10b, ADR-0164's amendment): starting its host,
 * a label, the port, or a password (`http://127.0.0.1:${port}/api/health`,
 * `https://${host}/x`), since the path after the origin is fixed.
 * Not handled: a parameter glued to text inside a segment (`/posts/post-${id}`) reads like a
 * path, and a first segment after a literal base's own path (`"https://h/api/" + resource`)
 * like an id; a parameter glued to a host's letters (`https://api${env}.example.com/x`) reads
 * like a path, and one at the very start like a base (`${origin}/api/health`).
 */
export function leadingHoles(parts: readonly UrlPart[]): Set<UrlPart> {
  const found = new Set<UrlPart>();
  let before = "";
  for (const part of parts) {
    if (part.kind === "text") {
      before += part.text;
      continue;
    }
    if (part.kind === "hole" && part.param === true && leadingAt(before)) found.add(part);
    before += VALUE_MARK;
  }
  return found;
}

/**
 * The parameter holes that only fill a literal origin (M5C.10b): those starting its host, a
 * label, the port, or a password (`http://127.0.0.1:${port}/x`, `https://${host}/x`), which
 * {@link leadingHoles} doesn't count, since the path after the origin is fixed.
 */
export function originHoles(parts: readonly UrlPart[]): Set<UrlPart> {
  const found = new Set<UrlPart>();
  let before = "";
  for (const part of parts) {
    if (part.kind === "text") {
      before += part.text;
      continue;
    }
    if (part.kind === "hole" && part.param === true && onlyOrigin(before)) found.add(part);
    before += VALUE_MARK;
  }
  return found;
}

/**
 * True when a hole after `before` is still in a literal origin and only fills it: it starts
 * the host, a label, the port, or a password. One glued after a value or after a host or port
 * that may be whole (`http://localhost${path}`, `http://${host}${path}`) may start the path.
 */
function onlyOrigin(before: string): boolean {
  if (/[?#]/.test(before) || before.startsWith(VALUE_MARK)) return false;
  const origin = LEADING_ORIGIN.exec(before);
  return (
    origin !== null &&
    origin[0].length === before.length &&
    !before.endsWith(VALUE_MARK) &&
    !HOST_END.test(before)
  );
}

/** True when a hole after `before` (text, with values as {@link VALUE_MARK}) is leading. */
function leadingAt(before: string): boolean {
  if (/[?#]/.test(before) || onlyOrigin(before)) return false;
  let path = before;
  if (path.startsWith(VALUE_MARK)) {
    path = path.slice(VALUE_MARK.length);
  } else {
    const origin = LEADING_ORIGIN.exec(path);
    // Glued to the origin's end (`onlyOrigin` took the rest): it may start the path.
    if (origin && origin[0].length === path.length) return true;
    if (origin) path = path.slice(origin[0].length);
  }
  if (path === "") return true;
  const segment = path.slice(path.lastIndexOf("/") + 1);
  if (segment !== "") return !segment.includes(VALUE_MARK);
  return /^\/+$/.test(path);
}

/**
 * Combine an axios `baseURL` with a request URL the way axios does: an absolute URL or an
 * empty base leaves the URL alone, an empty URL is the base, and otherwise one `/` joins
 * them (`base.replace(/\/?\/$/, "") + "/" + url.replace(/^\/+/, "")`).
 */
export function joinBaseURL(base: readonly UrlPart[], url: readonly UrlPart[]): UrlPart[] {
  const u = mergeParts(url);
  const b = mergeParts(base);
  if (isAbsolute(u) || b.length === 0) return u;
  if (u.length === 0) return b;
  const last = b[b.length - 1];
  const head = u[0];
  const left =
    last?.kind === "text" ? [...b.slice(0, -1), text(last.text.replace(/\/?\/$/, ""))] : b;
  const right = head?.kind === "text" ? [text(head.text.replace(/^\/+/, "")), ...u.slice(1)] : u;
  return mergeParts([...left, text("/"), ...right]);
}

/**
 * Combine an ofetch `baseURL` with a request URL the way ofetch does (ufo's `withBase`, M5C.3c):
 * a URL whose leading text already starts with a literal base, its trailing `/` dropped
 * (`withoutTrailingSlash`), is left alone, so `ofetch("/api/users", { baseURL: "/api" })` is
 * `/api/users`; otherwise as {@link joinBaseURL}. Like ufo, the check is a plain prefix test.
 */
export function withBase(base: readonly UrlPart[], url: readonly UrlPart[]): UrlPart[] {
  const b = mergeParts(base);
  const u = mergeParts(url);
  const [only] = b;
  const head = u[0];
  if (b.length === 1 && only?.kind === "text" && head?.kind === "text") {
    const prefix = (only.text.endsWith("/") ? only.text.slice(0, -1) : only.text) || "/";
    if (only.text !== "" && head.text.startsWith(prefix)) return u;
  }
  return joinBaseURL(base, url);
}

/**
 * Resolve a request URL against ky 2's `baseUrl` (M5C.3e), as ky does with URL resolution
 * against the page: a root-relative URL keeps only the base's origin (none for a
 * root-relative base, so the URL stands alone), and a relative one replaces the base's last
 * path segment (`users` on `/api/` is `/api/users`, on `/api` it's `/users`). A base whose last
 * segment can't be found (an env var alone before a relative URL), and `.`/`..`, `?`, `#`, or
 * `//` at the URL's start, give a hole. Absolute URLs never get here (`normalizeSite`).
 */
export function resolveKyBaseUrl(base: readonly UrlPart[], url: readonly UrlPart[]): UrlPart[] {
  const u = mergeParts(url);
  const b = mergeParts(base);
  const head = u[0];
  const first = b[0];
  const last = b[b.length - 1];
  if (b.length === 0) return u;
  if (head?.kind !== "text" || /^(\.|\?|#|\/\/)/.test(head.text)) return [HOLE];
  if (head.text.startsWith("/")) {
    if (first?.kind === "text" && first.text.startsWith("/") && !first.text.startsWith("//")) {
      return u;
    }
    return resolveURL(u, b);
  }
  if (last?.kind !== "text") return [HOLE];
  const origin = b.length === 1 ? ORIGIN.exec(last.text) : null;
  const directory =
    origin && origin[0].length === last.text.length
      ? `${last.text}/`
      : last.text.slice(0, last.text.lastIndexOf("/") + 1);
  if (directory === "") return [HOLE];
  return mergeParts([...b.slice(0, -1), text(directory), ...u]);
}

/**
 * `new URL(url, base)`: an absolute URL stands alone; two literals resolve with WHATWG
 * rules; a root-relative URL keeps the base's origin (literal, env var, or page origin).
 * Anything else is a hole, because the base's path is unknown.
 */
export function resolveURL(url: readonly UrlPart[], base: readonly UrlPart[]): UrlPart[] {
  const u = mergeParts(url);
  const head = u[0];
  if (head?.kind === "text" && /^[a-z][a-z\d+\-.]*:/i.test(head.text)) return u;
  const b = stripQuery(base);
  const origin = b[0];
  if (head?.kind === "text" && u.length === 1 && origin?.kind === "text" && b.length === 1) {
    try {
      return [text(new URL(head.text, origin.text).href)];
    } catch {
      return [HOLE];
    }
  }
  if (head?.kind !== "text" || !head.text.startsWith("/") || head.text.startsWith("//")) {
    return [HOLE];
  }
  if (origin?.kind === "env") return [fallbackOrigin(origin), ...u];
  if (origin?.kind === "origin") return [origin, ...u];
  if (origin?.kind === "text") {
    const match = ORIGIN.exec(origin.text);
    // The host must end inside this literal, not run on into a hole.
    if (match && (match[0].length < origin.text.length || b.length === 1)) {
      return mergeParts([text(match[0]), ...u]);
    }
  }
  return [HOLE];
}

/**
 * An env var whose fallback keeps only its literal origin: a root-relative `new URL()` drops
 * the base's path, the fallback's included.
 */
function fallbackOrigin(env: Extract<UrlPart, { kind: "env" }>): UrlPart {
  const fallback = mergeParts(env.fallback ?? []);
  const head = fallback[0];
  const match = head?.kind === "text" ? ORIGIN.exec(head.text) : null;
  // As in `resolveURL`: the host must end inside this literal, not run on into a hole.
  if (
    head?.kind === "text" &&
    match &&
    (match[0].length < head.text.length || fallback.length === 1)
  ) {
    return { kind: "env", name: env.name, fallback: [text(match[0])] };
  }
  return { kind: "env", name: env.name };
}

/**
 * What normalizing reads from a call site; `client` names its base in details (absent:
 * axios's, see {@link baseName}).
 */
export type SiteUrl = Pick<
  HttpCallSite,
  "url" | "baseURL" | "baseJoin" | "urlDetail" | "moduleFile" | "pageFunction"
> &
  Partial<Pick<HttpCallSite, "client">>;

/** A condition's truth taken as given while reading a site's URL (M12.1e5, ADR-0311). */
export interface ConditionAssumption {
  /** The declaration the condition's identifier names (a `MethodPairing`'s `condition`). */
  condition: ts.Declaration;
  truth: boolean;
}

/** Normalizes call-site URLs, reading values with one resolver's checkers. */
export interface UrlNormalizer {
  /** The parts an expression evaluates to; anything not statically known is a hole. */
  parts(value: ProgramExpression): UrlPart[];
  /**
   * A call site's URL, combined with its axios `baseURL`, as a pattern or `DYNAMIC_URL`.
   * With `bindings` (inlining a wrapper call), a URL or base that still starts with an
   * unbound parameter is `WRAPPER_DEPTH`: only a caller further out could supply it.
   */
  normalize(site: SiteUrl, bindings?: ParameterBindings): NormalizedUrl;
  /**
   * Like `normalize`, but one result per URL the code fixes statically (M5A.3h, ADR-0166):
   * each ternary branch and each value a `let` may hold where it is read is followed on its
   * own path, and paths that read the same are kept once, in path order (`true` branches and
   * earlier values first). Past {@link MAX_PATHS} paths, `normalize`'s single result. With
   * `assume`, a ternary whose condition is that declaration (maybe behind `!`) takes the branch
   * its truth picks, unless bindings already fix it (M12.1e5, ADR-0311).
   */
  alternatives(
    site: SiteUrl,
    bindings?: ParameterBindings,
    assume?: ConditionAssumption,
  ): NormalizedUrl[];
  /**
   * The parameters a call site's URL and `baseURL` read, which a wrapper caller could bind.
   * With `bindings`, the unbound ones read through them: a caller's own (M5C.7f).
   */
  parameters(
    site: Pick<HttpCallSite, "url" | "baseURL">,
    bindings?: ParameterBindings,
  ): ReadonlySet<ts.ParameterDeclaration>;
  /**
   * The parameters that reach the leading part of a call site's URL or `baseURL`
   * ({@link leadingHoles}): those that make its function a wrapper (M5A.3j). A parameter
   * whose position is lost (`new URL(path, base)`) counts as leading. With `bindings`, the
   * unbound ones that reach it through them: a caller's that make it a wrapper too (M5C.7f).
   */
  leadingParameters(
    site: Pick<HttpCallSite, "url" | "baseURL">,
    bindings?: ParameterBindings,
  ): ReadonlySet<ts.ParameterDeclaration>;
  /**
   * The parameters a call site's URL or `baseURL` reads only in a literal origin's host or
   * port ({@link originHoles}) on every path (M5C.10b): a caller passing its own parameter
   * there leaves the path fixed, so it isn't a wrapper over this site's function.
   */
  originParameters(
    site: Pick<HttpCallSite, "url" | "baseURL">,
    bindings?: ParameterBindings,
  ): ReadonlySet<ts.ParameterDeclaration>;
}

/** Where a site's parameters land: in the leading part, only in the origin, elsewhere. */
interface Placed {
  leading: Set<ts.ParameterDeclaration>;
  /** Parameters with a hole that only fills a literal origin. */
  origin: Set<ts.ParameterDeclaration>;
  /** Parameters with a hole outside the origin, or absorbed (`new URL(path, base)`). */
  other: Set<ts.ParameterDeclaration>;
}

/** Create a {@link UrlNormalizer} (see the file comment for what it reads). */
export function createUrlNormalizer(resolver: SymbolResolver): UrlNormalizer {
  const reader = createValueReader(resolver);
  const fields = createFieldReader((sp) => resolver.checkerOf(sp));
  /** The weakest import confidence crossed during the current `normalize` call. */
  let confidence: Confidence = "exact";
  const note = (c: Confidence): void => {
    confidence = weaker(confidence, c);
  };
  /** The wrapper parameters bound for the current `normalize` call, if inlining. */
  let bindings: ParameterBindings | undefined;
  /**
   * The string-builder call being read (M5C.7d): its parameters bound to the call's
   * arguments, and the scope (outer builder call and wrapper bindings) they are read in.
   */
  let frame: BuilderFrame | undefined;
  /** Parameters read without a binding during the current evaluation. */
  const used = new Set<ts.ParameterDeclaration>();
  /** The parameter each unbound parameter's hole stands for (`leadingParameters`). */
  const holes = new Map<UrlPart, ts.ParameterDeclaration>();
  /**
   * While `alternatives` runs one path: the option to take at each choice point (`0` past
   * the end), and the option taken and the number of options at each point reached so far.
   */
  let choices: { forced: number[]; taken: number[]; counts: number[] } | undefined;

  /**
   * One of several values an expression may have (ternary branches, a `let`'s reaching
   * values). Following one path in `alternatives`, the path's option; otherwise the value
   * when every option reads the same, their shared start and a hole when they differ only
   * after a literal `?` ({@link queryStart}), else a hole.
   */
  const choose = (options: readonly (() => UrlPart[])[]): UrlPart[] => {
    const [only] = options;
    if (options.length === 1 && only) return only();
    if (choices) {
      const pick = choices.forced[choices.taken.length] ?? 0;
      choices.taken.push(pick);
      choices.counts.push(options.length);
      return options[pick]?.() ?? [HOLE];
    }
    const all = options.map((option) => option());
    const first = JSON.stringify(all[0]);
    if (all.every((p) => JSON.stringify(p) === first) && all[0]) return all[0];
    return queryStart(all) ?? [HOLE];
  };

  /**
   * True when an identifier names a global, not something the repo declares. A JS file's
   * assignment to one of its properties (`process.env.X = …`) declares nothing (ADR-0211).
   */
  const isGlobal = (sp: ServiceProgram, identifier: ts.Identifier, name: string): boolean => {
    if (identifier.text !== name) return false;
    const declarations = reader.symbolAt(sp, identifier)?.declarations ?? [];
    return declarations.every((d) => d.getSourceFile().isDeclarationFile || isJsExpando(d));
  };

  /** True for `process.env` and `import.meta.env`. */
  const isEnvObject = (sp: ServiceProgram, expression: ts.Expression): boolean => {
    const e = unwrap(expression);
    if (!ts.isPropertyAccessExpression(e) || e.name.text !== "env") return false;
    const object = unwrap(e.expression);
    if (ts.isIdentifier(object)) return isGlobal(sp, object, "process");
    return ts.isMetaProperty(object) && object.keywordToken === ts.SyntaxKind.ImportKeyword;
  };

  /** The env var a `process.env.X` or `process.env["X"]` read names. */
  const envName = (sp: ServiceProgram, e: ts.Expression): string | undefined => {
    if (ts.isPropertyAccessExpression(e) && isEnvObject(sp, e.expression)) return e.name.text;
    if (
      ts.isElementAccessExpression(e) &&
      ts.isStringLiteralLike(e.argumentExpression) &&
      isEnvObject(sp, e.expression)
    ) {
      return e.argumentExpression.text;
    }
    return undefined;
  };

  /** True for `location.<name>` on the global `location` (or `window.location`, …). */
  const isLocationProperty = (
    sp: ServiceProgram,
    expression: ts.Expression,
    name: string,
  ): boolean => {
    const e = unwrap(expression);
    if (!ts.isPropertyAccessExpression(e) || e.name.text !== name) return false;
    const location = unwrap(e.expression);
    if (ts.isIdentifier(location)) return isGlobal(sp, location, "location");
    if (!ts.isPropertyAccessExpression(location) || location.name.text !== "location") {
      return false;
    }
    const owner = unwrap(location.expression);
    return (
      ts.isIdentifier(owner) &&
      ["document", "globalThis", "self", "window"].some((g) => isGlobal(sp, owner, g))
    );
  };

  /**
   * True for the page's origin spelled out (M12.1c): `location.protocol`, then exactly `//`,
   * then `location.host`, each on a global location as for `location.origin`. `host` keeps
   * the port and `hostname` doesn't, so `protocol + "//" + hostname` isn't the origin.
   */
  const isSpelledOrigin = (
    sp: ServiceProgram,
    protocol: ts.Expression,
    slashes: string,
    host: ts.Expression,
  ): boolean =>
    slashes === "//" &&
    isLocationProperty(sp, protocol, "protocol") &&
    isLocationProperty(sp, host, "host");

  /** A single string or number literal type, as text. */
  const literalType = (sp: ServiceProgram, e: ts.Expression): UrlPart[] | undefined => {
    const type = resolver.checkerOf(sp).getTypeAtLocation(e);
    if (type.isStringLiteral()) return [text(type.value)];
    if (type.isNumberLiteral()) return [text(String(type.value))];
    return undefined;
  };

  /** The env var a destructuring `const { X } = process.env` binds. */
  const destructuredEnv = (sp: ServiceProgram, d: ts.Declaration): string | undefined => {
    if (!ts.isBindingElement(d) || !ts.isObjectBindingPattern(d.parent)) return undefined;
    const declaration = d.parent.parent;
    if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
    if (!isEnvObject(sp, declaration.initializer)) return undefined;
    const key = d.propertyName ?? d.name;
    return ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
  };

  /**
   * A value's truthiness when it is static (M5C.10a): a literal, `undefined`, or a value whose
   * type is a single string or number literal, `undefined`, or `null`; else `undefined`.
   */
  const truthOf = (value: ProgramExpression): boolean | undefined => {
    const e = unwrap(value.expression);
    if (ts.isStringLiteralLike(e)) return e.text !== "";
    if (ts.isNumericLiteral(e)) return Number(e.text) !== 0;
    if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword) {
      return false;
    }
    if (ts.isTemplateExpression(e) && e.head.text !== "") return true;
    if (
      ts.isObjectLiteralExpression(e) ||
      ts.isArrayLiteralExpression(e) ||
      ts.isArrowFunction(e) ||
      ts.isFunctionExpression(e)
    ) {
      return true;
    }
    if (ts.isIdentifier(e) && isGlobal(value.sp, e, "undefined")) return false;
    const type = resolver.checkerOf(value.sp).getTypeAtLocation(e);
    if (type.isStringLiteral()) return type.value !== "";
    if (type.isNumberLiteral()) return type.value !== 0;
    if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) return false;
    return undefined;
  };

  /**
   * A ternary's condition while a call is inlined (M5C.10a, ADR-0164's amendment): a parameter,
   * maybe behind `!`, that the call binds to a missing argument (`undefined`, so falsy) or to a
   * value {@link truthOf} knows. `undefined` for any other condition, which keeps both branches.
   */
  const boundTruth = (sp: ServiceProgram, condition: ts.Expression): boolean | undefined => {
    let e = unwrap(condition);
    let negated = false;
    while (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      negated = !negated;
      e = unwrap(e.operand);
    }
    if (!ts.isIdentifier(e)) return undefined;
    const d = reader.symbolAt(sp, e)?.valueDeclaration;
    if (!d || !ts.isParameter(d)) return undefined;
    let truth: boolean | undefined;
    if (frame?.args.has(d)) {
      // A missing argument takes the parameter's default, read in the builder's own scope.
      const value =
        frame.args.get(d) ?? (d.initializer ? { sp, expression: d.initializer } : undefined);
      truth = value ? truthOf(value) : false;
    } else if (bindings?.has(d)) {
      const value = bindings.get(d);
      truth = bindings.missing?.has(d) ? false : value && truthOf(value);
    }
    return truth === undefined ? undefined : truth !== negated;
  };

  /** The condition `alternatives` takes as given for the current read, if any. */
  let assumed: ConditionAssumption | undefined;

  /**
   * A ternary's condition when it is {@link assumed}'s declaration, maybe behind `!`: the
   * truth assumed for it. `undefined` for any other condition.
   */
  const assumedTruth = (sp: ServiceProgram, condition: ts.Expression): boolean | undefined => {
    if (!assumed) return undefined;
    let e = unwrap(condition);
    let negated = false;
    while (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      negated = !negated;
      e = unwrap(e.operand);
    }
    if (!ts.isIdentifier(e)) return undefined;
    const declaration = reader.symbolAt(sp, e)?.valueDeclaration;
    return declaration === assumed.condition ? assumed.truth !== negated : undefined;
  };

  /** A parameter read: its bound value while inlining, else a parameter hole. */
  const parameterParts = (
    sp: ServiceProgram,
    e: ts.Identifier,
    d: ts.ParameterDeclaration,
    hops: number,
  ): UrlPart[] => {
    if (frame?.args.has(d)) {
      const arg = frame.args.get(d);
      // A missing argument takes the parameter's default, read in the builder's own scope.
      if (!arg) return d.initializer ? partsOf(sp, d.initializer, hops + 1) : [HOLE];
      // The argument is read where the builder was called.
      const inner = frame;
      frame = inner.outer;
      try {
        return partsOf(arg.sp, arg.expression, hops + 1);
      } finally {
        frame = inner;
      }
    }
    if (bindings?.has(d)) {
      const bound = bindings.get(d);
      if (!bound) return [HOLE];
      // The argument is read in the caller's scope, with the caller's own bindings if any.
      const outer = { bindings, frame };
      bindings = bindings.outer;
      frame = undefined;
      try {
        return partsOf(bound.sp, bound.expression, hops + 1);
      } finally {
        ({ bindings, frame } = outer);
      }
    }
    used.add(d);
    const literal = literalType(sp, e);
    if (literal) return literal;
    // A hole of its own, so `leadingParameters` can tell where this parameter landed.
    const hole: UrlPart = { kind: "hole", param: true };
    holes.set(hole, d);
    return [hole];
  };

  /**
   * What a read of a TanStack Query context's key stands for (see the file comment): the
   * parameter it reads when unbound, or the value it reads from the bound options object
   * (`outer`: in the caller's scope). `null` when it is such a read but can't be followed,
   * `undefined` when the expression is no such read.
   */
  type KeyRead = { param: ts.ParameterDeclaration } | { value: ProgramExpression; outer: boolean };

  /** The `queryKey` property of the object a context parameter holds. */
  const contextKey = (d: ts.ParameterDeclaration, hops: number): KeyRead | null => {
    if (!bindings?.has(d)) return { param: d };
    const bound = bindings.get(d);
    if (!bound) return null;
    const e = unwrap(bound.expression);
    const object = ts.isObjectLiteralExpression(e)
      ? { sp: bound.sp, expression: e }
      : reader.constObject(bound.sp, e, hops + 1);
    const key = object && objectProperty(object.sp, object.expression, "queryKey");
    return key ? { value: key, outer: true } : null;
  };

  /** Element `index` of the array literal (or `const` holding one) a key read gives. */
  const keyElement = (read: KeyRead | null, index: number, hops: number): KeyRead | null => {
    if (!read || "param" in read) return read;
    let e = unwrap(read.value.expression);
    let sp = read.value.sp;
    if (ts.isIdentifier(e)) {
      const symbol = reader.symbolAt(sp, e);
      const found = symbol && reader.resolveDeclaration(sp, symbol, hops + 1);
      const d = found?.declaration;
      if (found && d && ts.isVariableDeclaration(d) && d.initializer && isConst(d)) {
        note(found.confidence);
        e = unwrap(d.initializer);
        sp = found.sp;
      } else if (d && ts.isParameter(d)) {
        // The caller's own parameter (a custom hook's key): only a caller further out knows it.
        return read.outer ? { param: d } : null;
      }
    }
    if (!ts.isArrayLiteralExpression(e)) return null;
    const before = e.elements.slice(0, index + 1);
    if (before.some((x) => ts.isSpreadElement(x))) return null;
    const element = e.elements[index];
    return element && !ts.isOmittedExpression(element)
      ? { value: { sp, expression: element }, outer: read.outer }
      : null;
  };

  /** What a binding element read from a parameter's `queryKey` stands for. */
  const keyBinding = (d: ts.BindingElement, hops: number): KeyRead | null | undefined => {
    if (hops > MAX_HOPS) return null;
    const pattern = d.parent;
    if (ts.isObjectBindingPattern(pattern)) {
      const key = d.propertyName ?? d.name;
      const named =
        (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === "queryKey";
      if (!named || d.dotDotDotToken || !ts.isParameter(pattern.parent)) return undefined;
      return contextKey(pattern.parent, hops);
    }
    const owner = pattern.parent;
    if (!ts.isBindingElement(owner)) return undefined;
    const array = keyBinding(owner, hops + 1);
    if (array === undefined) return undefined;
    if (d.dotDotDotToken) return null;
    return keyElement(array, pattern.elements.indexOf(d), hops);
  };

  /** A key read (see {@link KeyRead}), if `e` is one. */
  const keyRead = (
    sp: ServiceProgram,
    e: ts.Expression,
    hops: number,
  ): KeyRead | null | undefined => {
    if (hops > MAX_HOPS) return undefined;
    if (ts.isIdentifier(e)) {
      const d = reader.symbolAt(sp, e)?.valueDeclaration;
      return d && ts.isBindingElement(d) ? keyBinding(d, hops) : undefined;
    }
    if (ts.isPropertyAccessExpression(e) && e.name.text === "queryKey") {
      const object = unwrap(e.expression);
      const d = ts.isIdentifier(object) ? reader.symbolAt(sp, object)?.valueDeclaration : undefined;
      return d && ts.isParameter(d) && ts.isIdentifier(d.name) ? contextKey(d, hops) : undefined;
    }
    if (ts.isElementAccessExpression(e) && ts.isNumericLiteral(e.argumentExpression)) {
      const array = keyRead(sp, unwrap(e.expression), hops + 1);
      if (array === undefined) return undefined;
      return keyElement(array, Number(e.argumentExpression.text), hops);
    }
    return undefined;
  };

  /** The parts a key read gives. */
  const keyParts = (read: KeyRead | null, hops: number): UrlPart[] => {
    if (!read) return [HOLE];
    if ("param" in read) {
      used.add(read.param);
      const hole: UrlPart = { kind: "hole", param: true };
      holes.set(hole, read.param);
      return [hole];
    }
    if (!read.outer) return partsOf(read.value.sp, read.value.expression, hops + 1);
    // The options object is read in the caller's scope, with the caller's own bindings if any.
    const outer = { bindings, frame };
    bindings = bindings?.outer;
    frame = undefined;
    try {
      return partsOf(read.value.sp, read.value.expression, hops + 1);
    } finally {
      ({ bindings, frame } = outer);
    }
  };

  /**
   * A read of one property of a parameter (M12.1e6, ADR-0312): `props.x` on an identifier
   * parameter, or `x` destructured from one, in the parameter itself (`({ x = d })`) or from it
   * by a `const` (`const { x } = props`). `fallback` is the binding's default, if any.
   */
  interface PropRead {
    param: ts.ParameterDeclaration;
    name: string;
    fallback: ts.Expression | undefined;
  }

  /** The identifier parameter (not a rest) an identifier names, if any. */
  const identifierParameter = (
    sp: ServiceProgram,
    e: ts.Identifier,
  ): ts.ParameterDeclaration | undefined => {
    const d = reader.symbolAt(sp, e)?.valueDeclaration;
    return d && ts.isParameter(d) && ts.isIdentifier(d.name) && !d.dotDotDotToken ? d : undefined;
  };

  /**
   * True when `param` is a React function component's or hook's, by React's own naming
   * contract: a component is capitalized (JSX treats a lowercase tag as HTML), a hook is
   * `use` then a capital or digit. The name is the function's own, or the `const` or property
   * it is assigned to. Any other function's object parameter reads as before (ADR-0312).
   */
  const reactFunctionParameter = (param: ts.ParameterDeclaration): boolean => {
    const fn = param.parent;
    let name: ts.Node | undefined =
      ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) ? fn.name : undefined;
    if (!name && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
      let holder: ts.Node = fn.parent;
      while (ts.isParenthesizedExpression(holder) || ts.isAsExpression(holder)) {
        holder = holder.parent;
      }
      if (ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder)) name = holder.name;
    }
    if (!name || !ts.isIdentifier(name)) return false;
    return /^[A-Z]/.test(name.text) || /^use[A-Z0-9]/.test(name.text);
  };

  /**
   * A {@link PropRead}, if `e` is one. A string builder's parameter (M5C.7d) isn't: those read
   * as before. A nested pattern, a rest element, or a computed key isn't either.
   */
  const propRead = (sp: ServiceProgram, e: ts.Expression): PropRead | undefined => {
    let read: PropRead | undefined;
    // `url.href` reads the URL a parameter holds, as before.
    if (ts.isPropertyAccessExpression(e) && e.name.text !== "href") {
      const object = unwrap(e.expression);
      const param = ts.isIdentifier(object) ? identifierParameter(sp, object) : undefined;
      if (param) read = { param, name: e.name.text, fallback: undefined };
    } else if (ts.isIdentifier(e)) {
      const d = reader.symbolAt(sp, e)?.valueDeclaration;
      const pattern = d && ts.isBindingElement(d) ? d.parent : undefined;
      if (!d || !ts.isBindingElement(d) || !pattern || !ts.isObjectBindingPattern(pattern)) {
        return undefined;
      }
      const key = d.propertyName ?? d.name;
      if (d.dotDotDotToken || !(ts.isIdentifier(key) || ts.isStringLiteralLike(key))) {
        return undefined;
      }
      const holder = pattern.parent;
      let param: ts.ParameterDeclaration | undefined;
      if (ts.isParameter(holder)) param = holder.dotDotDotToken ? undefined : holder;
      else if (ts.isVariableDeclaration(holder) && isConst(holder) && holder.initializer) {
        const from = unwrap(holder.initializer);
        param = ts.isIdentifier(from) ? identifierParameter(sp, from) : undefined;
      }
      if (param) read = { param, name: key.text, fallback: d.initializer };
    }
    return read && reactFunctionParameter(read.param) && !frame?.args.has(read.param)
      ? read
      : undefined;
  };

  /**
   * The parts a {@link PropRead} gives: while inlining a call that binds the parameter, the
   * argument's property `name` (an object literal's, an element's attributes, a `const`
   * object's, or a prop of the caller's own parameter), read in the caller's scope; if the
   * argument certainly lacks it, the binding's default, read here. Unbound, a parameter hole,
   * so a function whose URL starts with a prop is a wrapper. `e` is the read, for its type.
   */
  const propParts = (
    sp: ServiceProgram,
    e: ts.Expression | undefined,
    read: PropRead,
    hops: number,
  ): UrlPart[] => {
    const { param } = read;
    if (bindings?.has(param)) {
      const bound = bindings.get(param);
      if (!bound || bindings.missing?.has(param)) return [HOLE];
      let value: ConfigValue;
      // The argument is read in the caller's scope, with the caller's own bindings if any.
      const outer = { bindings, frame };
      bindings = bindings.outer;
      frame = undefined;
      try {
        const object = unwrap(bound.expression);
        if (ts.isJsxAttributes(object)) value = jsxAttribute(bound.sp, object, read.name);
        else if (ts.isObjectLiteralExpression(object)) {
          value = objectProperty(bound.sp, object, read.name);
        } else {
          const passed = ts.isIdentifier(object)
            ? identifierParameter(bound.sp, object)
            : undefined;
          // The caller's own props, passed on whole (`useThing(props)`).
          if (passed && reactFunctionParameter(passed)) {
            const whole = { param: passed, name: read.name, fallback: undefined };
            return propParts(bound.sp, undefined, whole, hops + 1);
          }
          const found = reader.constObject(bound.sp, object, hops + 1);
          value = found ? objectProperty(found.sp, found.expression, read.name) : null;
          if (found && value) note(found.confidence);
        }
        if (value) return partsOf(value.sp, value.expression, hops + 1);
      } finally {
        ({ bindings, frame } = outer);
      }
      return value === undefined && read.fallback ? partsOf(sp, read.fallback, hops + 1) : [HOLE];
    }
    used.add(param);
    const literal = e && literalType(sp, e);
    if (literal) return literal;
    // A hole of its own, so `leadingParameters` can tell where this parameter landed.
    const hole: UrlPart = { kind: "hole", param: true };
    holes.set(hole, param);
    return [hole];
  };

  const identifierParts = (sp: ServiceProgram, e: ts.Identifier, hops: number): UrlPart[] => {
    const symbol = reader.symbolAt(sp, e);
    const found = symbol && reader.resolveDeclaration(sp, symbol, hops + 1);
    if (found) {
      const d = found.declaration;
      if (ts.isParameter(d) && ts.isIdentifier(d.name)) return parameterParts(sp, e, d, hops);
      if (ts.isVariableDeclaration(d) && d.initializer && isConst(d)) {
        note(found.confidence);
        return partsOf(found.sp, d.initializer, hops + 1);
      }
      if (ts.isVariableDeclaration(d) && found.sp === sp) {
        // A local `let`: each value that can reach this read is an alternative (M5A.3h).
        const values = letValues(d, e, (id) => reader.symbolAt(sp, id) === symbol);
        if (values) return choose(values.map((v) => () => partsOf(sp, v, hops + 1)));
      }
      const env = destructuredEnv(found.sp, d);
      if (env !== undefined) {
        note(found.confidence);
        return [{ kind: "env", name: env }];
      }
    }
    return literalType(sp, e) ?? [HOLE];
  };

  /** A property of a const object literal, if `object` names one. */
  const constProperty = (
    sp: ServiceProgram,
    object: ts.Expression,
    name: string,
    hops: number,
  ): UrlPart[] | undefined => {
    const found = reader.constObject(sp, object, hops + 1);
    if (!found) return undefined;
    const value = objectProperty(found.sp, found.expression, name);
    if (!value) return [HOLE];
    note(found.confidence);
    return partsOf(value.sp, value.expression, hops + 1);
  };

  /**
   * The module and imported name an identifier's import names, read from the import's syntax
   * (`react` usually has no types to resolve without `node_modules`); `*` for a namespace.
   */
  const importOf = (
    sp: ServiceProgram,
    id: ts.Identifier,
  ): { module: string; name: string } | undefined => {
    const d = reader.symbolAt(sp, id)?.declarations?.[0];
    let declaration: ts.ImportDeclaration | ts.JSDocImportTag;
    let name: string;
    if (d && ts.isImportSpecifier(d)) {
      declaration = d.parent.parent.parent;
      name = (d.propertyName ?? d.name).text;
    } else if (d && ts.isNamespaceImport(d)) {
      declaration = d.parent.parent;
      name = "*";
    } else if (d && ts.isImportClause(d)) {
      declaration = d.parent;
      name = "default";
    } else {
      return undefined;
    }
    const specifier = declaration.moduleSpecifier;
    return ts.isStringLiteralLike(specifier) ? { module: specifier.text, name } : undefined;
  };

  /** `useCallback` or `useMemo` when a callee is that hook imported from `react`. */
  const reactHook = (sp: ServiceProgram, callee: ts.Expression): string | undefined => {
    const e = unwrap(callee);
    if (ts.isIdentifier(e)) {
      const found = importOf(sp, e);
      return found?.module === "react" && REACT_HOOKS.has(found.name) ? found.name : undefined;
    }
    if (!ts.isPropertyAccessExpression(e) || !REACT_HOOKS.has(e.name.text)) return undefined;
    const object = unwrap(e.expression);
    const found = ts.isIdentifier(object) ? importOf(sp, object) : undefined;
    const whole = found?.module === "react" && (found.name === "*" || found.name === "default");
    return whole ? e.name.text : undefined;
  };

  /**
   * The `url` property of `qs.stringifyUrl({ url, query })` when `qs` is the `query-string`
   * package's default or namespace import (M12.1e1, ADR-0307): `undefined` for any other call,
   * `null` when the first argument isn't an object literal whose `url` can be read.
   */
  const stringifyUrlTarget = (sp: ServiceProgram, call: ts.CallExpression): ConfigValue => {
    const callee = unwrap(call.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "stringifyUrl") {
      return undefined;
    }
    const object = unwrap(callee.expression);
    const found = ts.isIdentifier(object) ? importOf(sp, object) : undefined;
    if (found?.module !== "query-string" || !(found.name === "default" || found.name === "*")) {
      return undefined;
    }
    const [first] = call.arguments;
    const literal = first && unwrap(first);
    if (!literal || !ts.isObjectLiteralExpression(literal)) return null;
    return objectProperty(sp, literal, "url") ?? null;
  };

  /**
   * The repo function an expression holds: a function written in place, a name or const
   * object property holding one, or React's `useCallback(fn, deps)` (`fn`) and
   * `useMemo(() => fn, deps)` (what the factory returns).
   */
  const functionValue = (
    sp: ServiceProgram,
    expression: ts.Expression,
    hops: number,
  ): FoundFunction | undefined => {
    if (hops > MAX_HOPS) return undefined;
    const e = unwrap(expression);
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
      return { sp, fn: e, confidence: "exact" };
    }
    if (!ts.isCallExpression(e)) return calleeFunction(sp, e, hops + 1);
    const hook = reactHook(sp, e.expression);
    const [first] = e.arguments;
    if (!hook || !first || ts.isSpreadElement(first)) return undefined;
    if (hook === "useCallback") return functionValue(sp, first, hops + 1);
    const factory = functionValue(sp, first, hops + 1);
    const made = factory && returnedExpression(factory.fn);
    const inner = factory && made && functionValue(factory.sp, made, hops + 1);
    return inner && { ...inner, confidence: weaker(factory.confidence, inner.confidence) };
  };

  /** The function a callee names: a declaration, a `const`, or a const object's member. */
  const calleeFunction = (
    sp: ServiceProgram,
    callee: ts.Expression,
    hops: number,
  ): FoundFunction | undefined => {
    if (hops > MAX_HOPS) return undefined;
    const e = unwrap(callee);
    if (ts.isIdentifier(e)) {
      const symbol = reader.symbolAt(sp, e);
      const found = symbol && reader.resolveDeclaration(sp, symbol, hops + 1);
      const d = found?.declaration;
      if (!found || !d) return undefined;
      if (ts.isFunctionDeclaration(d)) return { sp: found.sp, fn: d, confidence: found.confidence };
      if (!ts.isVariableDeclaration(d) || !d.initializer || !isConst(d)) return undefined;
      const inner = functionValue(found.sp, d.initializer, hops + 1);
      return inner && { ...inner, confidence: weaker(found.confidence, inner.confidence) };
    }
    let name: string;
    if (ts.isPropertyAccessExpression(e)) name = e.name.text;
    else if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) {
      name = e.argumentExpression.text;
    } else return undefined;
    // A static or `#private` method (M9.1a7b): `Engine.basePath()`, `this.#getBaseUrl()`.
    const access = memberAccess(sp, e, hops);
    const member = access && fields.classMember(access.sp, access.access);
    if (access && member) {
      if (!("fn" in member) || !ts.isMethodDeclaration(member.fn)) return undefined;
      return { sp: access.sp, fn: member.fn, confidence: weaker(access.confidence, "heuristic") };
    }
    const object = reader.constObject(sp, e.expression, hops + 1);
    if (!object) return undefined;
    // The last member naming it wins, as at runtime; a spread or computed key could be it.
    for (let i = object.expression.properties.length - 1; i >= 0; i--) {
      const member = object.expression.properties[i];
      if (!member) continue;
      if (ts.isMethodDeclaration(member) && propertyName(member.name) === name) {
        return { sp: object.sp, fn: member, confidence: object.confidence };
      }
      const value = ownProperty(object.sp, member, name);
      if (value === undefined) continue;
      const inner = value ? functionValue(value.sp, value.expression, hops + 1) : undefined;
      return inner && { ...inner, confidence: weaker(object.confidence, inner.confidence) };
    }
    return undefined;
  };

  /**
   * A call of a repo string builder (M5C.7d): its returned expression read with the
   * parameters bound to the call's arguments, `undefined` when the callee is no builder.
   */
  const builderCall = (
    sp: ServiceProgram,
    call: ts.CallExpression,
    hops: number,
  ): UrlPart[] | undefined => {
    const builder = calleeFunction(sp, call.expression, hops + 1);
    const body = builder && builderBody(builder.fn);
    if (!builder || !body) return undefined;
    if (call.arguments.some((a) => ts.isSpreadElement(a))) return [HOLE];
    note(builder.confidence);
    const args = new Map(
      builder.fn.parameters.map(
        (p, i): [ts.ParameterDeclaration, ProgramExpression | undefined] => {
          const arg = call.arguments[i];
          return [p, arg && { sp, expression: arg }];
        },
      ),
    );
    const outer = frame;
    frame = { args, outer };
    try {
      return partsOf(builder.sp, body, hops + 1);
    } finally {
      frame = outer;
    }
  };

  /**
   * An instance field written once (`this.endpoint`, M9.1a7a, `fields.ts`): the value written,
   * at `heuristic`. It is read in the class's scope, where no wrapper's or builder's parameter
   * is bound, and a constructor parameter in it is a plain hole: no caller of the method
   * supplies it.
   */
  const fieldParts = (
    sp: ServiceProgram,
    e: ts.Expression,
    hops: number,
  ): UrlPart[] | undefined => {
    const value = fields.instanceField(sp, e);
    if (value) return classScopeParts(sp, value, hops);
    const own = fields.objectMember(sp, e);
    if (own) return classScopeParts(sp, own, hops);
    const found = memberAccess(sp, e, hops);
    const member = found && fields.classMember(found.sp, found.access);
    if (!found || !member) return undefined;
    if ("value" in member) {
      note(found.confidence);
      return classScopeParts(found.sp, member.value, hops);
    }
    const body = ts.isGetAccessorDeclaration(member.fn) ? builderBody(member.fn) : undefined;
    if (!body) return undefined;
    note(found.confidence);
    return classScopeParts(found.sp, body, hops);
  };

  /**
   * The class member a `this.<name>` read in a class, or a `<Class>.<name>` read, names
   * (M9.1a7b), with the program that holds the class and how surely it was reached.
   */
  const memberAccess = (
    sp: ServiceProgram,
    e: ts.Expression,
    hops: number,
  ): { sp: ServiceProgram; access: MemberAccess; confidence: Confidence } | undefined => {
    const own = thisAccess(e);
    if (own) return { sp, access: own, confidence: "exact" };
    if (!ts.isPropertyAccessExpression(e)) return undefined;
    const object = unwrap(e.expression);
    if (!ts.isIdentifier(object)) return undefined;
    const symbol = reader.symbolAt(sp, object);
    const found = symbol && reader.resolveDeclaration(sp, symbol, hops + 1);
    const d = found?.declaration;
    if (!found || !d || !ts.isClassDeclaration(d)) return undefined;
    const access = { cls: d, name: e.name.text, isStatic: true, viaThis: false };
    return { sp: found.sp, access, confidence: found.confidence };
  };

  /**
   * A value a class or object member holds, at `heuristic` (no write the scan can't see).
   * It is read in the member's own scope, where no wrapper's or builder's parameter is bound,
   * and a constructor parameter in it is a plain hole: no caller of the method supplies it.
   */
  const classScopeParts = (sp: ServiceProgram, value: ts.Expression, hops: number): UrlPart[] => {
    note("heuristic");
    const outer = { bindings, frame };
    const usedBefore = new Set(used);
    bindings = undefined;
    frame = undefined;
    try {
      return partsOf(sp, value, hops + 1).map((p) => (p.kind === "hole" && p.param ? HOLE : p));
    } finally {
      ({ bindings, frame } = outer);
      used.clear();
      for (const d of usedBefore) used.add(d);
    }
  };

  /** Expressions visited by the current `parts()` call (see {@link MAX_STEPS}). */
  let steps = 0;

  const partsOf = (sp: ServiceProgram, expression: ts.Expression, hops: number): UrlPart[] => {
    if (hops > MAX_HOPS) return [HOLE];
    if (++steps > MAX_STEPS) return [OVERFLOW_HOLE];
    const e = unwrap(expression);
    if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return [text(e.text)];
    if (ts.isTemplateExpression(e)) {
      const out: UrlPart[] = [text(e.head.text)];
      let spans: readonly ts.TemplateSpan[] = e.templateSpans;
      const [protocol, host] = spans;
      // `${location.protocol}//${location.host}/api` (M12.1c).
      if (
        e.head.text === "" &&
        protocol &&
        host &&
        isSpelledOrigin(sp, protocol.expression, protocol.literal.text, host.expression)
      ) {
        out.splice(0, 1, { kind: "origin" }, text(host.literal.text));
        spans = spans.slice(2);
      }
      for (const span of spans) {
        out.push(...partsOf(sp, span.expression, hops + 1), text(span.literal.text));
      }
      return mergeParts(out);
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) {
        // `location.protocol + "//" + location.host` (M12.1c), the left-nested `+` it parses as.
        const left = unwrap(e.left);
        if (ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.PlusToken) {
          const slashes = unwrap(left.right);
          if (
            ts.isStringLiteralLike(slashes) &&
            isSpelledOrigin(sp, left.left, slashes.text, e.right)
          ) {
            return [{ kind: "origin" }];
          }
        }
        return mergeParts([...partsOf(sp, e.left, hops + 1), ...partsOf(sp, e.right, hops + 1)]);
      }
      if (op === ts.SyntaxKind.PlusEqualsToken) {
        // A `let`'s `url += v;` (lets.ts) is read only inside the query: `v` starts with `?` or
        // `&`, or a literal `?` is already in `url` (M5C.10e). Any other append is a hole.
        const left = mergeParts(partsOf(sp, e.left, hops + 1));
        const right = mergeParts(partsOf(sp, e.right, hops + 1));
        const [first] = right;
        const query = first?.kind === "text" && /^[?&]/.test(first.text);
        return query || hasQuery(left) ? mergeParts([...left, ...right]) : [HOLE];
      }
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        // `process.env.API_URL ?? "http://localhost:3000/api"`: the env var is the base, and
        // the fallback says what follows it and where it points by default (ADR-0158).
        const left = partsOf(sp, e.left, hops + 1);
        const [env] = left;
        // An unbound parameter or prop, or its fallback: its hole keeps its place, so one in the
        // query (`?q=${props.q || ""}`) doesn't count as leading (M12.1e6).
        if (env?.kind === "hole" && env.param && left.length === 1) return left;
        if (left.length !== 1 || env?.kind !== "env") return [HOLE];
        if (env.fallback !== undefined) return left;
        // A parameter only in the fallback doesn't make the function a wrapper.
        const usedBefore = new Set(used);
        const fallback = partsOf(sp, e.right, hops + 1);
        used.clear();
        for (const d of usedBefore) used.add(d);
        return [{ kind: "env", name: env.name, fallback: mergeParts(fallback) }];
      }
      return [HOLE];
    }
    if (ts.isConditionalExpression(e)) {
      const truth = boundTruth(sp, e.condition) ?? assumedTruth(sp, e.condition);
      if (truth !== undefined) return partsOf(sp, truth ? e.whenTrue : e.whenFalse, hops + 1);
      return choose([
        () => partsOf(sp, e.whenTrue, hops + 1),
        () => partsOf(sp, e.whenFalse, hops + 1),
      ]);
    }
    if (ts.isNewExpression(e)) {
      const callee = unwrap(e.expression);
      const args = e.arguments ?? [];
      if (!ts.isIdentifier(callee) || !isURLConstructor(sp, callee)) return [HOLE];
      if (args.some((a) => ts.isSpreadElement(a))) return [HOLE];
      const [url, base] = args;
      if (!url) return [HOLE];
      const urlParts = partsOf(sp, url, hops + 1);
      return base ? resolveURL(urlParts, partsOf(sp, base, hops + 1)) : urlParts;
    }
    if (ts.isCallExpression(e)) {
      const callee = unwrap(e.expression);
      if (e.arguments.length === 0 && ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "toString") return partsOf(sp, callee.expression, hops + 1);
      }
      const trim = trailingSlashTrim(e);
      if (trim) return trimTrailingSlashes(partsOf(sp, trim.value, hops + 1), trim.all);
      const withQuery = stringifyUrlTarget(sp, e);
      if (withQuery !== undefined) {
        if (!withQuery) return [HOLE];
        return mergeParts([...partsOf(withQuery.sp, withQuery.expression, hops + 1), text("?")]);
      }
      const [only] = e.arguments;
      if (
        e.arguments.length === 1 &&
        only &&
        !ts.isSpreadElement(only) &&
        ts.isIdentifier(callee) &&
        isGlobal(sp, callee, "String")
      ) {
        return partsOf(sp, only, hops + 1);
      }
      return builderCall(sp, e, hops) ?? [HOLE];
    }
    const env = envName(sp, e);
    if (env !== undefined) return [{ kind: "env", name: env }];
    if (isLocationProperty(sp, e, "origin")) return [{ kind: "origin" }];
    const key = keyRead(sp, e, hops);
    if (key !== undefined) return keyParts(key, hops);
    if (ts.isIdentifier(e)) {
      const prop = propRead(sp, e);
      return prop ? propParts(sp, e, prop, hops) : identifierParts(sp, e, hops);
    }
    const field = fieldParts(sp, e, hops);
    if (field) return field;
    const prop = propRead(sp, e);
    if (prop) return propParts(sp, e, prop, hops);
    if (ts.isPropertyAccessExpression(e)) {
      const fromEnum = reader.enumString(sp, e);
      if (fromEnum !== undefined) return [text(fromEnum)];
      const property = constProperty(sp, e.expression, e.name.text, hops);
      if (property) return property;
      const literal = literalType(sp, e);
      if (literal) return literal;
      // `url.href` where `url` is a `new URL(...)`.
      return e.name.text === "href" ? partsOf(sp, e.expression, hops + 1) : [HOLE];
    }
    if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) {
      return (
        constProperty(sp, e.expression, e.argumentExpression.text, hops) ??
        literalType(sp, e) ?? [HOLE]
      );
    }
    return [HOLE];
  };

  /** True when a callee is the global `URL` class or `URL` imported from `url`/`node:url`. */
  const isURLConstructor = (sp: ServiceProgram, callee: ts.Identifier): boolean => {
    const declarations = reader.symbolAt(sp, callee)?.declarations ?? [];
    if (declarations.every((d) => d.getSourceFile().isDeclarationFile || isJsExpando(d))) {
      return callee.text === "URL";
    }
    return declarations.every((d) => {
      if (!ts.isImportSpecifier(d) || (d.propertyName ?? d.name).text !== "URL") return false;
      const specifier = d.parent.parent.parent.moduleSpecifier;
      return ts.isStringLiteralLike(specifier) && ["node:url", "url"].includes(specifier.text);
    });
  };

  const parts = (value: ProgramExpression): UrlPart[] => {
    steps = 0;
    return mergeParts(partsOf(value.sp, value.expression, 0));
  };

  /** True when part of a value was too large or complex to read. */
  const overflowed = (p: readonly UrlPart[]): boolean =>
    p.some((part) => part.kind === "hole" && part.overflow === true);

  const dynamic = (detail: DynamicUrlDetail): NormalizedUrl => ({
    resolved: false,
    reason: "DYNAMIC_URL",
    detail,
  });

  /** True when inlining and the parts start with a parameter no binding supplied. */
  const startsWithParameter = (p: readonly UrlPart[]): boolean => {
    const first = p[0];
    return bindings !== undefined && first?.kind === "hole" && first.param === true;
  };

  const normalize = (site: SiteUrl, scope?: ParameterBindings): NormalizedUrl => {
    confidence = "exact";
    bindings = scope;
    try {
      return normalizeSite(site);
    } finally {
      bindings = undefined;
      used.clear();
      holes.clear();
    }
  };

  const normalizeSite = (site: SiteUrl): NormalizedUrl => {
    if (site.url === null) return dynamic(site.urlDetail ?? DYNAMIC_URL_DETAIL.url);
    if (site.moduleFile) {
      return { resolved: false, reason: "NO_MATCHING_ROUTE", detail: MODULE_FILE_DETAIL };
    }
    let url = parts(site.url);
    if (overflowed(url)) return dynamic(DYNAMIC_URL_DETAIL.tooComplex);
    if (startsWithParameter(url)) return deeper(WRAPPER_DEPTH_DETAIL.url);
    if (url[0]?.kind === "hole") return dynamic(DYNAMIC_URL_DETAIL.leadingHole);
    if (site.baseURL !== undefined && !isAbsolute(url)) {
      const name = baseName(site);
      if (site.baseURL === null) return dynamic(BASE_DETAIL.unreadable(name));
      const base = parts(site.baseURL);
      if (overflowed(base)) return dynamic(DYNAMIC_URL_DETAIL.tooComplex);
      if (startsWithParameter(base)) return deeper(wrapperDepthBase(name));
      if (base[0]?.kind === "hole") return dynamic(BASE_DETAIL.leadingHole(name));
      const head = mergeParts(url)[0];
      // ky 1 throws on this ("`input` must not begin with a slash when using `prefixUrl`").
      if (site.baseJoin === "kyPrefixUrl" && head?.kind === "text" && head.text.startsWith("/")) {
        return dynamic(DYNAMIC_URL_DETAIL.kyPrefixUrlSlash);
      }
      url =
        site.baseJoin === "withBase"
          ? withBase(base, url)
          : site.baseJoin === "kyBaseUrl"
            ? resolveKyBaseUrl(base, url)
            : joinBaseURL(base, url);
      if (overflowed(url)) return dynamic(DYNAMIC_URL_DETAIL.tooComplex);
    }
    const result = toUrlPattern(url);
    if ("detail" in result) return dynamic(result.detail);
    // Sent from a page whose origin isn't the script's service (M12.3c, ADR-0326).
    const { base } = result.pattern;
    if (site.pageFunction && (base.kind === "path" || base.kind === "page")) {
      return dynamic(DYNAMIC_URL_DETAIL.pageFunction);
    }
    return {
      resolved: true,
      pattern: result.pattern,
      text: formatUrlPattern(result.pattern),
      confidence,
    };
  };

  const alternatives = (
    site: SiteUrl,
    scope?: ParameterBindings,
    assume?: ConditionAssumption,
  ): NormalizedUrl[] => {
    assumed = assume;
    try {
      return paths(site, scope);
    } finally {
      assumed = undefined;
    }
  };

  /** `alternatives`'s paths, with {@link assumed} set. */
  const paths = (site: SiteUrl, scope?: ParameterBindings): NormalizedUrl[] => {
    const out: NormalizedUrl[] = [];
    const seen = new Set<string>();
    let forced: number[] = [];
    for (let path = 0; path < MAX_PATHS; path++) {
      const state = { forced, taken: [] as number[], counts: [] as number[] };
      choices = state;
      let url: NormalizedUrl;
      try {
        url = normalize(site, scope);
      } finally {
        choices = undefined;
      }
      const key = JSON.stringify(url);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(url);
      }
      // The next path: the last choice point with an option left takes its next option.
      let i = state.taken.length - 1;
      while (i >= 0 && (state.taken[i] ?? 0) + 1 >= (state.counts[i] ?? 0)) i--;
      if (i < 0) return out;
      forced = [...state.taken.slice(0, i), (state.taken[i] ?? 0) + 1];
    }
    // Too many paths: the alternatives that differ collapse to a hole, as without them.
    return [normalize(site, scope)];
  };

  const deeper = (detail: WrapperDepthDetail): NormalizedUrl => ({
    resolved: false,
    reason: "WRAPPER_DEPTH",
    detail,
  });

  const parameters = (
    site: Pick<HttpCallSite, "url" | "baseURL">,
    scope?: ParameterBindings,
  ): ReadonlySet<ts.ParameterDeclaration> => {
    used.clear();
    bindings = scope;
    try {
      if (site.url) parts(site.url);
      if (site.baseURL) parts(site.baseURL);
    } finally {
      bindings = undefined;
    }
    const found = new Set(used);
    used.clear();
    holes.clear();
    return found;
  };

  /** Read `site`'s placed parameters on each path with `scope` bound. */
  const placedWith = (
    site: Pick<HttpCallSite, "url" | "baseURL">,
    scope: ParameterBindings | undefined,
  ): Placed => {
    bindings = scope;
    try {
      return placedIn(site);
    } finally {
      bindings = undefined;
    }
  };

  const leadingParameters = (
    site: Pick<HttpCallSite, "url" | "baseURL">,
    scope?: ParameterBindings,
  ): ReadonlySet<ts.ParameterDeclaration> => placedWith(site, scope).leading;

  const originParameters = (
    site: Pick<HttpCallSite, "url" | "baseURL">,
    scope?: ParameterBindings,
  ): ReadonlySet<ts.ParameterDeclaration> => {
    const { origin, other } = placedWith(site, scope);
    return new Set([...origin].filter((d) => !other.has(d)));
  };

  /**
   * Where a site's parameters land, read on each path through its ternaries and `let` values
   * (M5C.10a, ADR-0164's amendment): a parameter is leading when it is on some path, so one
   * that only fills a later hole of one branch (`slug ? \`/x/${slug}\` : "/y"`) isn't absorbed
   * into the hole the branches collapse to. Past {@link MAX_PATHS} paths, one read.
   */
  const placedIn = (site: Pick<HttpCallSite, "url" | "baseURL">): Placed => {
    const found: Placed = { leading: new Set(), origin: new Set(), other: new Set() };
    const add = (read: Placed): void => {
      for (const key of ["leading", "origin", "other"] as const) {
        for (const d of read[key]) found[key].add(d);
      }
    };
    let forced: number[] = [];
    for (let path = 0; path < MAX_PATHS; path++) {
      const state = { forced, taken: [] as number[], counts: [] as number[] };
      choices = state;
      try {
        add(placedOnPath(site));
      } finally {
        choices = undefined;
      }
      // The next path, as in `alternatives`.
      let i = state.taken.length - 1;
      while (i >= 0 && (state.taken[i] ?? 0) + 1 >= (state.counts[i] ?? 0)) i--;
      if (i < 0) return found;
      forced = [...state.taken.slice(0, i), (state.taken[i] ?? 0) + 1];
    }
    return placedOnPath(site);
  };

  /** Where a site's parameters land on one read (one path while `choices` is set). */
  const placedOnPath = (site: Pick<HttpCallSite, "url" | "baseURL">): Placed => {
    used.clear();
    holes.clear();
    const found: Placed = { leading: new Set(), origin: new Set(), other: new Set() };
    /** Parameters with a hole of their own left in the URL's or base's parts. */
    const placed = new Set<ts.ParameterDeclaration>();
    // The URL and the base on their own: axios's join adds a `/` that the URL doesn't have.
    for (const value of [site.url, site.baseURL]) {
      if (!value) continue;
      const p = parts(value);
      const leading = leadingHoles(p);
      const origin = originHoles(p);
      for (const part of p) {
        const d = holes.get(part);
        if (!d) continue;
        placed.add(d);
        if (leading.has(part)) found.leading.add(d);
        (origin.has(part) ? found.origin : found.other).add(d);
      }
    }
    // A parameter whose hole was absorbed (`new URL(path, base)`) may be anywhere.
    for (const d of used) {
      if (placed.has(d)) continue;
      found.leading.add(d);
      found.other.add(d);
    }
    used.clear();
    holes.clear();
    return found;
  };

  return { parts, normalize, alternatives, parameters, leadingParameters, originParameters };
}

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";

import { parseRid, patchNumberFromId, patchPrefixFromNumber } from "../shared/definition.ts";
import { RadicleIssueCob, type RadicleIssue, toRadicleIssue } from "./radicleIssueJson.ts";
import { parseJobCommitsBatch, parseJobLog, type RadicleJob } from "./radicleJobJson.ts";
import { RadiclePatchCob, type RadiclePatch, toRadiclePatch } from "./radiclePatchJson.ts";

export class RadicleCliError extends Schema.TaggedError<RadicleCliError>()("RadicleCliError", {
  operation: Schema.String,
  reason: Schema.Literals(["missing-cli", "unauthenticated", "not-found", "failed"]),
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const INSTALL_HINT =
  "Install Radicle (`rad` 1.10 or later) from https://radicle.dev and run `rad auth` on the T3 Code server.";

// `rad` opens an editor when a message is missing; with no terminal that would hang, so fail.
const NO_EDITOR = { EDITOR: "false", VISUAL: "false", GIT_EDITOR: "false" };

export interface RadicleRepository {
  /** The repository ID without `rad:`, in its own case. */
  readonly rid: string;
  /** The node's copy of the repository, which holds every peer's refs and patch revisions. */
  readonly storage: string;
}

export interface RadicleProject {
  readonly name: string;
  readonly description: string;
  readonly defaultBranch: string;
  readonly delegates: ReadonlyArray<string>;
}

export interface RadicleSelf {
  readonly did: string;
  readonly alias: string | null;
}

const Payload = Schema.Struct({
  "xyz.radicle.project": Schema.Struct({
    name: Schema.String,
    description: Schema.optional(Schema.String),
    defaultBranch: Schema.String,
  }),
});
const decodePayload = decodeJsonResult(Payload);
const decodePatchCob = decodeJsonResult(RadiclePatchCob);
const decodeIssueCob = decodeJsonResult(RadicleIssueCob);

const PATCH_TYPE = "xyz.radicle.patch";
const ISSUE_TYPE = "xyz.radicle.issue";
const JOB_TYPE = "xyz.radworks.job";
type CobType = typeof PATCH_TYPE | typeof ISSUE_TYPE | typeof JOB_TYPE;

const LOG_TAIL_BYTES = 4 * 1024 * 1024;
const HTTP_LOG_TIMEOUT = "30 seconds" as const;
const HTTP_DISCOVERY_TIMEOUT = "10 seconds" as const;
const DISCOVERY_PATH = "/.well-known/radicle-ci.json";

/** A local file:// log path from a job record, refusing encoded or relative segments. */
const LOG_PATH = /^\/[A-Za-z0-9._/-]+$/u;

const CiDiscovery = Schema.Struct({
  rerun: Schema.optional(Schema.String),
});
const CiErrorBody = Schema.Struct({
  error: Schema.optional(Schema.String),
});
const decodeCiDiscovery = decodeJsonResult(CiDiscovery);
const decodeCiErrorBody = decodeJsonResult(CiErrorBody);

function parseHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

/** Resolves `candidate` against `base` only when it stays on the same origin. */
function resolveSameOriginUrl(candidate: string, base: URL): string | null {
  try {
    const resolved = new URL(candidate, base);
    return (resolved.protocol === "http:" || resolved.protocol === "https:") &&
      resolved.origin === base.origin
      ? resolved.toString()
      : null;
  } catch {
    return null;
  }
}

/** Extracts a same-origin `rel="rerun"` target from an RFC 8288 Link header. */
function parseRerunLinkHeader(header: string, base: URL): string | null {
  for (const part of header.split(",")) {
    const match = /^<([^>]+)>(.*)$/u.exec(part.trim());
    if (!match?.[1]) continue;
    const params = match[2] ?? "";
    const relMatch = /;\s*rel\s*=\s*(?:"([^"]+)"|([^\s;,]+))/iu.exec(params);
    const rels = (relMatch?.[1] ?? relMatch?.[2] ?? "").toLowerCase().split(/\s+/u);
    if (!rels.includes("rerun")) continue;
    const resolved = resolveSameOriginUrl(match[1], base);
    if (resolved !== null) return resolved;
  }
  return null;
}

const DELEGATE_LINE = /^(did:key:\S+)(?:\s+\((.+)\))?$/u;
// A row of `rad follow`'s table: DID, alias, policy.
const FOLLOW_ROW = /(did:key:z[1-9A-HJ-NP-Za-km-z]+)\s+(\S+)\s+(?:allow|block)\b/u;

/** `rad clone` names a remote `alias@NID` for every delegate it knows. */
function aliasesFromRemoteNames(names: ReadonlyArray<string>): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();
  for (const name of names) {
    const at = name.lastIndexOf("@");
    if (at <= 0) continue;
    const nid = name.slice(at + 1);
    if (/^z6Mk[1-9A-HJ-NP-Za-km-z]+$/u.test(nid)) aliases.set(`did:key:${nid}`, name.slice(0, at));
  }
  return aliases;
}

function parseDelegates(
  stdout: string,
): ReadonlyArray<{ readonly did: string; readonly alias: string | null }> {
  return stdout.split("\n").flatMap((line) => {
    const match = DELEGATE_LINE.exec(line.trim());
    return match?.[1] ? [{ did: match[1], alias: match[2] ?? null }] : [];
  });
}

interface RepositoryInput {
  readonly cwd: string;
  readonly repository: RadicleRepository;
}

export class RadicleCli extends Context.Service<
  RadicleCli,
  {
    readonly rad: (input: {
      readonly operation: string;
      readonly cwd: string;
      readonly args: ReadonlyArray<string>;
      readonly timeoutMs?: number;
    }) => Effect.Effect<string, RadicleCliError>;
    /** Git in `cwd`, which may be the repository's storage. */
    readonly git: (input: {
      readonly operation: string;
      readonly cwd: string;
      readonly args: ReadonlyArray<string>;
      readonly stdin?: string;
      readonly allowNonZeroExit?: boolean;
      readonly maxOutputBytes?: number;
    }) => Effect.Effect<SourceControlHost.SourceControlProcessOutput, RadicleCliError>;
    readonly self: (cwd: string) => Effect.Effect<RadicleSelf, RadicleCliError>;
    /** The repository `selector` (`rad:z…`) names, else the one `cwd` is a checkout of. */
    readonly repository: (input: {
      readonly cwd: string;
      readonly selector?: string | undefined;
    }) => Effect.Effect<RadicleRepository, RadicleCliError>;
    readonly project: (input: RepositoryInput) => Effect.Effect<RadicleProject, RadicleCliError>;
    /** DIDs to aliases, from the delegates, the checkout's peer remotes, and this node. */
    readonly aliases: (
      input: RepositoryInput,
    ) => Effect.Effect<ReadonlyMap<string, string>, RadicleCliError>;
    readonly listPatches: (
      input: RepositoryInput,
    ) => Effect.Effect<ReadonlyArray<RadiclePatch>, RadicleCliError>;
    readonly listIssues: (
      input: RepositoryInput,
    ) => Effect.Effect<ReadonlyArray<RadicleIssue>, RadicleCliError>;
    /** The issue whose ID is `key` or starts with it. */
    readonly getIssue: (
      input: RepositoryInput & { readonly key: string },
    ) => Effect.Effect<RadicleIssue, RadicleCliError>;
    /** radicle-ci-broker's jobs for any of `commits`, or every job when absent. */
    readonly listJobs: (
      input: RepositoryInput & { readonly commits?: ReadonlyArray<string> },
    ) => Effect.Effect<ReadonlyArray<RadicleJob>, RadicleCliError>;
    /** A run's log from its job record's http(s):// URL or local file:// path. */
    readonly readJobLog: (input: {
      readonly cwd: string;
      readonly url: string;
    }) => Effect.Effect<string, RadicleCliError>;
    /** Queues a rerun of `commit` using the rerun endpoint advertised by the CI server. */
    readonly rerunJob: (
      input: RepositoryInput & { readonly commit: string; readonly logUrl: string },
    ) => Effect.Effect<void, RadicleCliError>;
    /** The patch whose ID starts with `number`'s hex digits. */
    readonly getPatch: (
      input: RepositoryInput & { readonly number: number },
    ) => Effect.Effect<RadiclePatch, RadicleCliError>;
  }
>()("@t3tools/source-control-radicle/server/RadicleCli") {}

const SHOW_BATCH = 100;

const make = Effect.gen(function* () {
  const { process } = yield* SourceControlHost.SourceControlHost;
  const fileSystem = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;
  let cachedSelf: RadicleSelf | null = null;
  let cachedHome: string | null = null;

  const toError = (operation: string, command: string) => (cause: { readonly _tag: string }) =>
    new RadicleCliError({
      operation,
      cause,
      ...(cause._tag === "VcsProcessSpawnError"
        ? { reason: "missing-cli" as const, detail: INSTALL_HINT }
        : { reason: "failed" as const, detail: `\`${command}\` failed in ${operation}.` }),
    });

  const rad: RadicleCli["Service"]["rad"] = (input) =>
    process
      .run({
        operation: `RadicleCli.${input.operation}`,
        command: "rad",
        args: input.args,
        cwd: input.cwd,
        env: NO_EDITOR,
        timeoutMs: input.timeoutMs ?? 30_000,
        maxOutputBytes: 16 * 1024 * 1024,
      })
      .pipe(
        Effect.map((output) => output.stdout),
        Effect.mapError(toError(input.operation, "rad")),
      );

  const git: RadicleCli["Service"]["git"] = (input) =>
    process
      .run({
        operation: `RadicleCli.${input.operation}`,
        command: "git",
        args: input.args,
        cwd: input.cwd,
        env: NO_EDITOR,
        timeoutMs: 60_000,
        ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
        ...(input.allowNonZeroExit ? { allowNonZeroExit: true } : {}),
        maxOutputBytes: input.maxOutputBytes ?? 16 * 1024 * 1024,
        outputMode: "truncate",
      })
      .pipe(Effect.mapError(toError(input.operation, "git")));

  const self = Effect.fn("RadicleCli.self")(function* (cwd: string) {
    if (cachedSelf !== null) return cachedSelf;
    const did = (yield* rad({ operation: "self", cwd, args: ["self", "--did"] })).trim();
    if (!did.startsWith("did:key:")) {
      return yield* new RadicleCliError({
        operation: "self",
        reason: "unauthenticated",
        detail: "Run `rad auth` on the T3 Code server to create a Radicle identity.",
      });
    }
    const alias = (yield* rad({ operation: "self", cwd, args: ["self", "--alias"] })).trim();
    cachedSelf = { did, alias: alias.length > 0 ? alias : null };
    return cachedSelf;
  });

  const home = Effect.fn("RadicleCli.home")(function* (cwd: string) {
    if (cachedHome !== null) return cachedHome;
    cachedHome = (yield* rad({ operation: "home", cwd, args: ["self", "--home"] })).trim();
    return cachedHome;
  });

  const repository = Effect.fn("RadicleCli.repository")(function* (input: {
    readonly cwd: string;
    readonly selector?: string | undefined;
  }) {
    // Callers may lowercase the selector, and `rad` needs the ID's case: the checkout's own ID
    // and the node's storage, named by ID, both keep it.
    const wanted = input.selector?.trim().replace(/^rad:/u, "").toLowerCase() || null;
    const local = yield* rad({ operation: "repository", cwd: input.cwd, args: ["."] }).pipe(
      Effect.map((stdout) => parseRid(stdout.trim())),
      Effect.orElseSucceed(() => null),
    );
    const stored =
      wanted === null || local?.toLowerCase() === wanted
        ? null
        : yield* fileSystem.readDirectory(`${yield* home(input.cwd)}/storage`).pipe(
            Effect.map((names) => names.find((name) => name.toLowerCase() === wanted) ?? null),
            Effect.orElseSucceed(() => null),
          );
    const rid = wanted === null || local?.toLowerCase() === wanted ? local : stored;
    if (rid === null) {
      return yield* new RadicleCliError({
        operation: "repository",
        reason: "not-found",
        detail:
          wanted === null
            ? "This checkout is not a Radicle repository. Run `rad init` or `rad clone` first."
            : "This node does not have that Radicle repository. Clone it with `rad clone` first.",
      });
    }
    return { rid, storage: `${yield* home(input.cwd)}/storage/${rid}` };
  });

  const project = Effect.fn("RadicleCli.project")(function* (input: RepositoryInput) {
    const repo = `rad:${input.repository.rid}`;
    const [payloadOutput, delegatesOutput] = yield* Effect.all(
      [
        rad({ operation: "project", cwd: input.cwd, args: ["inspect", repo, "--payload"] }),
        rad({ operation: "project", cwd: input.cwd, args: ["inspect", repo, "--delegates"] }),
      ],
      { concurrency: 2 },
    );
    const payload = decodePayload(payloadOutput);
    if (Result.isFailure(payload)) {
      return yield* new RadicleCliError({
        operation: "project",
        reason: "failed",
        detail: "Could not read the repository's Radicle project payload.",
        cause: payload.failure,
      });
    }
    const data = payload.success["xyz.radicle.project"];
    return {
      name: data.name,
      description: data.description ?? "",
      defaultBranch: data.defaultBranch,
      delegates: parseDelegates(delegatesOutput).map((delegate) => delegate.did),
    } satisfies RadicleProject;
  });

  const aliases = Effect.fn("RadicleCli.aliases")(function* (input: RepositoryInput) {
    const [delegates, remotes, follows, me] = yield* Effect.all(
      [
        rad({
          operation: "aliases",
          cwd: input.cwd,
          args: ["inspect", `rad:${input.repository.rid}`, "--delegates"],
        }),
        git({ operation: "aliases", cwd: input.cwd, args: ["remote"], allowNonZeroExit: true }),
        // Followed nodes, such as a CI node, are named nowhere else.
        rad({ operation: "aliases", cwd: input.cwd, args: ["follow"] }).pipe(
          Effect.orElseSucceed(() => ""),
        ),
        self(input.cwd),
      ],
      { concurrency: 4 },
    );
    const map = new Map(
      aliasesFromRemoteNames(remotes.stdout.split("\n").map((name) => name.trim())),
    );
    for (const line of follows.split("\n")) {
      const row = FOLLOW_ROW.exec(line);
      if (row?.[1] && row[2]) map.set(row[1], row[2]);
    }
    for (const delegate of parseDelegates(delegates)) {
      if (delegate.alias !== null) map.set(delegate.did, delegate.alias);
    }
    if (me.alias !== null) map.set(me.did, me.alias);
    return map;
  });

  const listCobIds = (input: RepositoryInput, type: CobType) =>
    rad({
      operation: "listCobs",
      cwd: input.cwd,
      args: ["cob", "list", "--repo", `rad:${input.repository.rid}`, "--type", type],
    }).pipe(
      Effect.map((stdout) =>
        stdout
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => /^[0-9a-f]{40}$/u.test(line)),
      ),
    );

  /** One JSON document per object, in batches so a long list stays within argument limits. */
  const showCobs = Effect.fn("RadicleCli.showCobs")(function* <A>(
    input: RepositoryInput & { readonly ids: ReadonlyArray<string> },
    type: CobType,
    decode: (line: string, requested: ReadonlySet<string>) => Result.Result<A | null, unknown>,
  ) {
    const objects: Array<A> = [];
    for (let start = 0; start < input.ids.length; start += SHOW_BATCH) {
      const ids = input.ids.slice(start, start + SHOW_BATCH);
      const requested = new Set(ids);
      const stdout = yield* rad({
        operation: "showCobs",
        cwd: input.cwd,
        args: [
          "cob",
          "show",
          "--repo",
          `rad:${input.repository.rid}`,
          "--type",
          type,
          ...ids.flatMap((id) => ["--object", id]),
        ],
      });
      for (const line of stdout.split("\n")) {
        if (line.trim().length === 0) continue;
        const decoded = decode(line, requested);
        if (Result.isFailure(decoded)) {
          return yield* new RadicleCliError({
            operation: "showCobs",
            reason: "failed",
            detail: `Could not read a Radicle ${type === PATCH_TYPE ? "patch" : type === ISSUE_TYPE ? "issue" : "CI job"}. Check that \`rad\` is version 1.10 or later.`,
            cause: decoded.failure,
          });
        }
        if (decoded.success !== null) objects.push(decoded.success);
      }
    }
    return objects;
  });

  const decodePatch = (line: string, requested: ReadonlySet<string>) =>
    Result.map(decodePatchCob(line), (cob) => toRadiclePatch(cob, requested));
  const decodeIssue = (line: string, requested: ReadonlySet<string>) =>
    Result.map(decodeIssueCob(line), (cob) => toRadicleIssue(cob, requested));

  const listPatches = Effect.fn("RadicleCli.listPatches")(function* (input: RepositoryInput) {
    const ids = yield* listCobIds(input, PATCH_TYPE);
    return yield* showCobs({ ...input, ids }, PATCH_TYPE, decodePatch);
  });

  const getPatch = Effect.fn("RadicleCli.getPatch")(function* (
    input: RepositoryInput & { readonly number: number },
  ) {
    const prefix = patchPrefixFromNumber(input.number);
    const ids = (yield* listCobIds(input, PATCH_TYPE)).filter(
      (id) => id.startsWith(prefix) && patchNumberFromId(id) === input.number,
    );
    const [patch] =
      ids.length === 1 ? yield* showCobs({ ...input, ids }, PATCH_TYPE, decodePatch) : [];
    if (patch === undefined) {
      return yield* new RadicleCliError({
        operation: "getPatch",
        reason: "not-found",
        detail:
          ids.length > 1
            ? `More than one patch starts with ${prefix}.`
            : `No patch starting with ${prefix} was found in this repository.`,
      });
    }
    return patch;
  });

  const listIssues = Effect.fn("RadicleCli.listIssues")(function* (input: RepositoryInput) {
    const ids = yield* listCobIds(input, ISSUE_TYPE);
    return yield* showCobs({ ...input, ids }, ISSUE_TYPE, decodeIssue);
  });

  const getIssue = Effect.fn("RadicleCli.getIssue")(function* (
    input: RepositoryInput & { readonly key: string },
  ) {
    const key = input.key.trim().toLowerCase();
    const ids = /^[0-9a-f]{7,40}$/u.test(key)
      ? (yield* listCobIds(input, ISSUE_TYPE)).filter((id) => id.startsWith(key))
      : [];
    const [issue] =
      ids.length === 1 ? yield* showCobs({ ...input, ids }, ISSUE_TYPE, decodeIssue) : [];
    if (issue === undefined) {
      return yield* new RadicleCliError({
        operation: "getIssue",
        reason: "not-found",
        detail:
          ids.length > 1
            ? `More than one issue starts with ${key}.`
            : "No such issue in this repository. Name it by its ID or an ID prefix.",
      });
    }
    return issue;
  });

  const JOB_BATCH = 1000;

  // A job's commit never changes, so each record is read once to learn it.
  const jobCommits = new Map<string, string>();

  const listJobIds = (input: RepositoryInput) =>
    git({
      operation: "listJobIds",
      cwd: input.repository.storage,
      args: [
        "--git-dir",
        input.repository.storage,
        "for-each-ref",
        "--format=%(refname)",
        `refs/namespaces/*/refs/cobs/${JOB_TYPE}/*`,
      ],
    }).pipe(
      Effect.map((output) => {
        const seen = new Set<string>();
        for (const line of output.stdout.split("\n")) {
          const id = line.trim().split("/").at(-1) ?? "";
          if (/^[0-9a-f]{40}$/u.test(id)) seen.add(id);
        }
        return [...seen];
      }),
      Effect.catch(() => listCobIds(input, JOB_TYPE)),
    );

  // Reading each job root's `0` blob via `git cat-file --batch` avoids spawning `rad cob log` per job.
  const loadJobCommits = Effect.fn("RadicleCli.loadJobCommits")(function* (
    input: RepositoryInput,
    ids: ReadonlyArray<string>,
  ) {
    for (let start = 0; start < ids.length; start += JOB_BATCH) {
      const batch = ids.slice(start, start + JOB_BATCH);
      const output = yield* git({
        operation: "readJobCommits",
        cwd: input.repository.storage,
        args: ["--git-dir", input.repository.storage, "cat-file", "--batch"],
        stdin: batch.map((id) => `${id}:0\n`).join(""),
        allowNonZeroExit: true,
      }).pipe(Effect.orElseSucceed(() => null));
      if (output === null || output.exitCode !== 0) return;
      for (const [id, commit] of parseJobCommitsBatch(batch, output.stdout)) {
        jobCommits.set(id, commit);
      }
    }
  });

  const readJob = (input: RepositoryInput, id: string) =>
    rad({
      operation: "readJob",
      cwd: input.cwd,
      args: [
        "cob",
        "log",
        "--repo",
        `rad:${input.repository.rid}`,
        "--type",
        JOB_TYPE,
        "--object",
        id,
        "--format",
        "json",
      ],
    }).pipe(Effect.map((stdout) => parseJobLog(id, stdout)));

  const listJobs = Effect.fn("RadicleCli.listJobs")(function* (
    input: RepositoryInput & { readonly commits?: ReadonlyArray<string> },
  ) {
    const wanted = input.commits === undefined ? null : new Set(input.commits);
    const ids = yield* listJobIds(input);
    if (wanted !== null) {
      const unknown = ids.filter((id) => !jobCommits.has(id));
      if (unknown.length > 0) yield* loadJobCommits(input, unknown);
    }
    const jobs: Array<RadicleJob> = [];
    for (const id of ids) {
      const known = jobCommits.get(id);
      if (known !== undefined && wanted !== null && !wanted.has(known)) continue;
      const job = yield* readJob(input, id);
      if (job === null) continue;
      jobCommits.set(id, job.commit);
      if (wanted === null || wanted.has(job.commit)) jobs.push(job);
    }
    return jobs;
  });

  const executeHttp = (
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    timeout: typeof HTTP_LOG_TIMEOUT | typeof HTTP_DISCOVERY_TIMEOUT,
  ) =>
    httpClient.execute(request).pipe(
      Effect.timeout(timeout),
      Effect.mapError(
        (cause) =>
          new RadicleCliError({
            operation,
            reason: "failed",
            detail: `Request to ${request.url} failed.`,
            cause,
          }),
      ),
    );

  const readJobLog = Effect.fn("RadicleCli.readJobLog")(function* (input: {
    readonly cwd: string;
    readonly url: string;
  }) {
    const httpUrl = parseHttpUrl(input.url);
    if (httpUrl !== null) {
      const target = httpUrl.toString();
      const first = yield* executeHttp(
        "readJobLog",
        HttpClientRequest.get(target).pipe(
          HttpClientRequest.setHeader("range", `bytes=-${LOG_TAIL_BYTES}`),
        ),
        HTTP_LOG_TIMEOUT,
      );
      const response =
        first.status === 416
          ? yield* executeHttp("readJobLog", HttpClientRequest.get(target), HTTP_LOG_TIMEOUT)
          : first;
      if (response.status < 200 || response.status >= 300) {
        return yield* new RadicleCliError({
          operation: "readJobLog",
          reason: response.status === 404 ? "not-found" : "failed",
          detail: `Fetching CI log failed (HTTP ${response.status}).`,
        });
      }
      const text = yield* response.text.pipe(
        Effect.mapError(
          (cause) =>
            new RadicleCliError({
              operation: "readJobLog",
              reason: "failed",
              detail: "Reading CI log response failed.",
              cause,
            }),
        ),
      );
      return text.slice(-LOG_TAIL_BYTES);
    }

    // Legacy local file:// fallback: not decoded so percent-escaped paths are refused.
    const path = input.url.startsWith("file://") ? input.url.slice("file://".length) : null;
    if (path === null || !LOG_PATH.test(path) || path.includes("..")) {
      return yield* new RadicleCliError({
        operation: "readJobLog",
        reason: "not-found",
        detail: "Only http(s):// or local file:// CI log URLs can be read.",
      });
    }
    return yield* fileSystem.readFileString(path).pipe(
      Effect.map((text) => text.slice(-LOG_TAIL_BYTES)),
      Effect.mapError(
        (cause) =>
          new RadicleCliError({
            operation: "readJobLog",
            reason: "not-found",
            detail: "The log file is not on this machine.",
            cause,
          }),
      ),
    );
  });

  const discoverRerunUrl = Effect.fn("RadicleCli.discoverRerunUrl")(function* (logUrl: URL) {
    const wellKnownUrl = new URL(DISCOVERY_PATH, logUrl.origin).toString();
    const wellKnown = yield* executeHttp(
      "rerunJob",
      HttpClientRequest.get(wellKnownUrl).pipe(HttpClientRequest.acceptJson),
      HTTP_DISCOVERY_TIMEOUT,
    ).pipe(Effect.option);
    if (
      wellKnown._tag === "Some" &&
      wellKnown.value.status >= 200 &&
      wellKnown.value.status < 300
    ) {
      const body = yield* wellKnown.value.text.pipe(Effect.orElseSucceed(() => ""));
      const decoded = decodeCiDiscovery(body);
      if (Result.isSuccess(decoded) && decoded.success.rerun) {
        const resolved = resolveSameOriginUrl(decoded.success.rerun, logUrl);
        if (resolved !== null) return resolved;
      }
    }

    const head = yield* executeHttp(
      "rerunJob",
      HttpClientRequest.make("HEAD")(logUrl.toString()),
      HTTP_DISCOVERY_TIMEOUT,
    ).pipe(Effect.option);
    if (head._tag === "Some") {
      const link = head.value.headers.link;
      if (typeof link === "string") {
        const resolved = parseRerunLinkHeader(link, logUrl);
        if (resolved !== null) return resolved;
      }
    }

    return null;
  });

  const rerunJob = Effect.fn("RadicleCli.rerunJob")(function* (
    input: RepositoryInput & { readonly commit: string; readonly logUrl: string },
  ) {
    if (!/^[0-9a-f]{40}$/u.test(input.commit)) {
      return yield* new RadicleCliError({
        operation: "rerunJob",
        reason: "failed",
        detail: "Only a full 40-character commit SHA can be rerun.",
      });
    }
    const logUrl = parseHttpUrl(input.logUrl);
    if (logUrl === null) {
      return yield* new RadicleCliError({
        operation: "rerunJob",
        reason: "failed",
        detail: "This CI broker does not expose an HTTP rerun endpoint.",
      });
    }
    const rerunUrl = yield* discoverRerunUrl(logUrl);
    if (rerunUrl === null) {
      return yield* new RadicleCliError({
        operation: "rerunJob",
        reason: "failed",
        detail: "This CI broker does not advertise a rerun endpoint.",
      });
    }
    const response = yield* executeHttp(
      "rerunJob",
      HttpClientRequest.post(rerunUrl).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bodyJsonUnsafe({
          rid: `rad:${input.repository.rid}`,
          commit: input.commit,
        }),
      ),
      HTTP_LOG_TIMEOUT,
    );
    if (response.status < 200 || response.status >= 300) {
      const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      const decoded = decodeCiErrorBody(text);
      const serverError =
        Result.isSuccess(decoded) && decoded.success.error ? decoded.success.error : null;
      return yield* new RadicleCliError({
        operation: "rerunJob",
        reason: "failed",
        detail: serverError ?? `CI rerun failed (HTTP ${response.status}).`,
      });
    }
  });

  return RadicleCli.of({
    rad,
    git,
    self,
    repository,
    project,
    aliases,
    listPatches,
    getPatch,
    listIssues,
    getIssue,
    listJobs,
    readJobLog,
    rerunJob,
  });
});

export const layer = Layer.effect(RadicleCli, make);

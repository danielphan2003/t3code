import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { patchNumberFromId } from "../shared/definition.ts";
import { parseJobLog } from "./radicleJobJson.ts";
import * as RadiclePullRequestProvider from "./RadiclePullRequestProvider.ts";
import {
  CI_NODE,
  PATCH,
  PATCH_HEAD,
  RID,
  jobOps,
  radicleLayer,
  type Run,
} from "./radicleTestFixtures.ts";

const ref = { cwd: "/repo", host: "radicle", repository: `rad:${RID.toLowerCase()}` };
const number = patchNumberFromId(PATCH);

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
}

const requestBodyText = (request: HttpClientRequest.HttpClientRequest): string | null => {
  if (request.body._tag === "Uint8Array") {
    return new TextDecoder().decode(request.body.body);
  }
  return null;
};

const mockHttp = (
  handler: (request: RecordedRequest) => Response,
  recorded?: Array<RecordedRequest>,
) =>
  HttpClient.make((request) => {
    const entry: RecordedRequest = {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: requestBodyText(request),
    };
    recorded?.push(entry);
    return Effect.succeed(HttpClientResponse.fromWeb(request, handler(entry)));
  });

it("reads a job's commit and runs, even when a run finishes in the second it started", () => {
  // `rad cob log --format json` from radicle-ci-broker 0.32.1, newest first, with one rerun.
  const job = parseJobLog(
    "19047f29166a5bc1f2125c728df26b66fa56869e",
    [
      `{"actions":[{"Finished":{"reason":"Succeeded","uuid":"bc25"}}],"author":"${CI_NODE}","timestamp":1795480429000}`,
      `{"actions":[{"Run":{"log":"https://ci.example/runs/2.log","uuid":"bc25"}}],"author":"${CI_NODE}","timestamp":1795480429000}`,
      `{"actions":[{"Finished":{"reason":"Failed","uuid":"42a1"}}],"author":"${CI_NODE}","timestamp":1795480183000}`,
      `{"actions":[{"Run":{"log":"https://ci.example/runs/1.log","uuid":"42a1"}}],"author":"${CI_NODE}","timestamp":1795480181000}`,
      `{"actions":[{"Request":{"oid":"e02cadacafa7049307f49b4de10c0cf87f75aba2"}}],"author":"${CI_NODE}","timestamp":1795480181000}`,
    ].join("\n"),
  );
  assert.strictEqual(job?.commit, "e02cadacafa7049307f49b4de10c0cf87f75aba2");
  assert.deepStrictEqual(
    job?.runs.map((run) => [run.uuid, run.result]),
    [
      ["42a1", "Failed"],
      ["bc25", "Succeeded"],
    ],
  );
});

it.effect("shows one check per CI node from its latest run of the patch head", () => {
  const runs: Array<Run> = [];
  return Effect.gen(function* () {
    const provider = yield* RadiclePullRequestProvider.make;
    const { checks } = yield* provider.getChangeRequestChecks!({ ...ref, number });
    assert.deepStrictEqual(checks, [
      {
        name: `CI (${CI_NODE.slice(0, 7)}…${CI_NODE.slice(-7)})`,
        status: "success",
        description: "Succeeded",
        url: "https://ci.example/runs/second.log",
      },
    ]);
    const cobLogs = runs
      .filter((run) => run.command === "rad" && run.args[0] === "cob" && run.args[1] === "log")
      .map((run) => run.args[run.args.indexOf("--object") + 1]);
    assert.deepStrictEqual(cobLogs, [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    ]);
  }).pipe(
    Effect.provide(
      radicleLayer({
        runs,
        jobs: {
          // A rerun can open a new job for the same commit; the newer run is the one shown.
          aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: jobOps(PATCH_HEAD, [
            { uuid: "first", at: 1_000, result: "Failed" },
          ]),
          bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: jobOps(PATCH_HEAD, [
            { uuid: "second", at: 2_000, result: "Succeeded" },
          ]),
          cccccccccccccccccccccccccccccccccccccccc: jobOps(
            "0000000000000000000000000000000000000000",
            [{ uuid: "other", at: 3_000, result: "Failed" }],
          ),
        },
      }),
    ),
  );
});

it.effect("reports a run that has not finished as pending", () =>
  Effect.gen(function* () {
    const provider = yield* RadiclePullRequestProvider.make;
    const { checks } = yield* provider.getChangeRequestChecks!({ ...ref, number });
    assert.strictEqual(checks[0]?.status, "pending");
    assert.strictEqual(checks[0]?.description, "Running");
  }).pipe(
    Effect.provide(
      radicleLayer({
        runs: [],
        jobs: {
          aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: jobOps(PATCH_HEAD, [
            { uuid: "now", at: 1_000 },
          ]),
        },
      }),
    ),
  ),
);

it.effect(
  "reads HTTP(S) logs with Range, retries on 416, and reads safe local file:// logs",
  () => {
    const requests: Array<RecordedRequest> = [];
    const http = mockHttp((req) => {
      if (req.url === "https://ci.example/runs/run.log") {
        return new Response("line 1\nline 2\njob exit status 1\n", { status: 206 });
      }
      if (req.url === "https://ci.example/runs/empty.log") {
        if (req.headers.range) return new Response("", { status: 416 });
        return new Response("fallback line\n", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }, requests);

    return Effect.gen(function* () {
      const provider = yield* RadiclePullRequestProvider.make;
      const [httpLog, retried, localLog, unsafe, escaped] = yield* provider.getCheckLogs!({
        ...ref,
        checks: [
          { name: "CI", url: "https://ci.example/runs/run.log" },
          { name: "Empty", url: "https://ci.example/runs/empty.log" },
          { name: "Local", url: "file:///var/lib/ci/reports/local.log" },
          { name: "Unsafe", url: "file:///var/lib/ci/x;rm -rf ~" },
          { name: "Escaped", url: "file:///var/lib/ci/bad%.log" },
        ],
        tailLines: 1,
      });
      assert.strictEqual(httpLog?.log, "job exit status 1");
      assert.isTrue(httpLog?.truncated);
      assert.strictEqual(retried?.log, "fallback line");
      assert.strictEqual(localLog?.log, "local failure");
      assert.isTrue(localLog?.truncated);
      assert.isNull(unsafe?.log);
      assert.isNotNull(unsafe?.detail);
      assert.isNull(escaped?.log);
      assert.isNotNull(escaped?.detail);
      assert.strictEqual(requests[0]?.headers.range, `bytes=-${4 * 1024 * 1024}`);
      assert.strictEqual(requests[1]?.url, "https://ci.example/runs/empty.log");
      assert.isDefined(requests[1]?.headers.range);
      assert.strictEqual(requests[2]?.url, "https://ci.example/runs/empty.log");
      assert.isUndefined(requests[2]?.headers.range);
    }).pipe(
      Effect.provide(
        radicleLayer({
          runs: [],
          http,
          files: { "/var/lib/ci/reports/local.log": "line 1\nlocal failure\n" },
        }),
      ),
    );
  },
);

it.effect(
  "discovers rerun endpoint from /.well-known/radicle-ci.json and posts rid + commit",
  () => {
    const requests: Array<RecordedRequest> = [];
    const http = mockHttp((req) => {
      if (req.method === "GET" && req.url === "https://ci.example/.well-known/radicle-ci.json") {
        return new Response(JSON.stringify({ version: 1, rerun: "/runs/rerun" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (req.method === "POST" && req.url === "https://ci.example/runs/rerun") {
        return new Response(JSON.stringify({ queued: true }), {
          status: 202,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }, requests);

    return Effect.gen(function* () {
      const provider = yield* RadiclePullRequestProvider.make;
      const [rerun, unknown] = yield* provider.rerunChecks!({
        ...ref,
        checks: [
          { name: "CI", url: "https://ci.example/runs/first.log" },
          { name: "CI", url: "https://ci.example/runs/missing.log" },
        ],
      });
      assert.isTrue(rerun?.rerun);
      assert.isNull(rerun?.detail);
      assert.isFalse(unknown?.rerun);
      const post = requests.find((r) => r.method === "POST");
      assert.strictEqual(post?.url, "https://ci.example/runs/rerun");
      assert.deepStrictEqual(JSON.parse(post?.body ?? "{}"), {
        rid: `rad:${RID}`,
        commit: PATCH_HEAD,
      });
    }).pipe(
      Effect.provide(
        radicleLayer({
          runs: [],
          http,
          jobs: {
            aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: jobOps(PATCH_HEAD, [
              { uuid: "first", at: 1_000, result: "Failed" },
            ]),
          },
        }),
      ),
    );
  },
);

it.effect("falls back to HEAD Link rel=rerun header and rejects cross-origin rerun targets", () => {
  const requests: Array<RecordedRequest> = [];
  const http = mockHttp((req) => {
    if (req.method === "HEAD" && req.url === "https://ci.example/runs/first.log") {
      return new Response("", {
        status: 200,
        headers: { link: '<https://evil.example/rerun>; rel="rerun", </api/rerun>; rel="rerun"' },
      });
    }
    if (req.method === "POST" && req.url === "https://ci.example/api/rerun") {
      return new Response(JSON.stringify({ queued: true }), { status: 202 });
    }
    return new Response("Not Found", { status: 404 });
  }, requests);

  return Effect.gen(function* () {
    const provider = yield* RadiclePullRequestProvider.make;
    const [rerun] = yield* provider.rerunChecks!({
      ...ref,
      checks: [{ name: "CI", url: "https://ci.example/runs/first.log" }],
    });
    assert.isTrue(rerun?.rerun);
    const posts = requests.filter((r) => r.method === "POST");
    assert.deepStrictEqual(
      posts.map((r) => r.url),
      ["https://ci.example/api/rerun"],
    );
  }).pipe(
    Effect.provide(
      radicleLayer({
        runs: [],
        http,
        jobs: {
          aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: jobOps(PATCH_HEAD, [
            { uuid: "first", at: 1_000, result: "Failed" },
          ]),
        },
      }),
    ),
  );
});

it.effect("reports cleanly when a broker advertises no rerun endpoint or returns an error", () => {
  const http = mockHttp((req) => {
    if (req.method === "GET" && req.url === "https://err.example/.well-known/radicle-ci.json") {
      return new Response(JSON.stringify({ rerun: "/runs/rerun" }), { status: 200 });
    }
    if (req.method === "POST" && req.url === "https://err.example/runs/rerun") {
      return new Response(JSON.stringify({ error: "the CI node does not have that repo" }), {
        status: 404,
      });
    }
    return new Response("Not Found", { status: 404 });
  });

  return Effect.gen(function* () {
    const provider = yield* RadiclePullRequestProvider.make;
    const [noRerun, legacyFile, serverErr] = yield* provider.rerunChecks!({
      ...ref,
      checks: [
        { name: "Upstream", url: "https://ci.example/runs/upstream.log" },
        { name: "Legacy", url: "file:///var/lib/ci/reports/legacy.log" },
        { name: "Error", url: "https://err.example/runs/fail.log" },
      ],
    });
    assert.isFalse(noRerun?.rerun);
    assert.include(noRerun?.detail ?? "", "advertise a rerun endpoint");
    assert.isFalse(legacyFile?.rerun);
    assert.include(legacyFile?.detail ?? "", "HTTP rerun endpoint");
    assert.isFalse(serverErr?.rerun);
    assert.strictEqual(serverErr?.detail, "the CI node does not have that repo");
  }).pipe(
    Effect.provide(
      radicleLayer({
        runs: [],
        http,
        jobs: {
          aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: jobOps(PATCH_HEAD, [
            { uuid: "upstream", at: 1_000, result: "Failed" },
          ]),
          bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: jobOps(PATCH_HEAD, [
            {
              uuid: "legacy",
              at: 2_000,
              result: "Failed",
              log: "file:///var/lib/ci/reports/legacy.log",
            },
          ]),
          cccccccccccccccccccccccccccccccccccccccc: jobOps(PATCH_HEAD, [
            {
              uuid: "fail",
              at: 3_000,
              result: "Failed",
              log: "https://err.example/runs/fail.log",
            },
          ]),
        },
      }),
    ),
  );
});

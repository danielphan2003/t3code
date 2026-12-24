import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestSyncKey } from "./pullRequestSyncKey.ts";

describe("pullRequestSyncKey", () => {
  const reference = { projectId: ProjectId.make("project"), repository: "web", number: 7 };
  it("normalizes complete hosted aliases without requiring a checkout", () => {
    expect(
      pullRequestSyncKey({
        ...reference,
        host: "org.visualstudio.com",
        repository: "project/_git/web",
      }),
    ).toEqual({ host: "dev.azure.com", repository: "org/project/_git/web", number: 7 });
    expect(
      pullRequestSyncKey({ ...reference, host: "github.com", repository: "acme/web" }),
    ).toEqual({ host: "github.com", repository: "acme/web", number: 7 });
    expect(pullRequestSyncKey(reference)).toBeNull();
  });

  it("matches Radicle references with or without the rad: prefix", () => {
    const rid = "z3SgcygQQnhbJ4THtGPyG5UVTrDsc";
    const identity = {
      canonicalKey: `radicle/${rid.toLowerCase()}`,
      locator: { source: "git-remote" as const, remoteName: "rad", remoteUrl: `rad://${rid}` },
      provider: SourceControlProviderKind.make("radicle"),
      name: rid,
      displayName: `rad:${rid}`,
    };
    const expected = { host: "radicle", repository: rid.toLowerCase(), number: 866071867573 };
    expect(
      pullRequestSyncKey(
        {
          projectId: ProjectId.make("project"),
          host: "radicle",
          repository: rid.toLowerCase(),
          number: 866071867573,
        },
        identity,
      ),
    ).toEqual(expected);
    expect(
      pullRequestSyncKey(
        {
          projectId: ProjectId.make("project"),
          host: "radicle",
          repository: `rad:${rid}`,
          number: 866071867573,
        },
        identity,
      ),
    ).toEqual(expected);
  });

  it("resolves bare Azure DevOps repositories across cloud host aliases within the same org", () => {
    const identity = (canonicalKey: string): RepositoryIdentity => ({
      canonicalKey,
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}` },
      displayName: canonicalKey,
      provider: SourceControlProviderKind.make("azure-devops"),
      owner: "acme",
      name: "web",
    });
    const legacy = identity("acme.visualstudio.com/proj/_git/web");
    const modern = identity("dev.azure.com/acme/proj/_git/web");
    const expected = { host: "dev.azure.com", repository: "acme/proj/_git/web", number: 7 };

    expect(pullRequestSyncKey({ ...reference, host: "dev.azure.com" }, legacy)).toEqual(expected);
    expect(pullRequestSyncKey({ ...reference, host: "acme.visualstudio.com" }, modern)).toEqual(
      expected,
    );
    expect(
      pullRequestSyncKey({ ...reference, host: "otherorg.visualstudio.com" }, modern),
    ).toBeNull();
  });
});

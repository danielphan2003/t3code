import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { canonicalRepositoryPath } from "@t3tools/shared/git";
import type { ChangeRequestLink } from "@t3tools/source-control-core/shared/definition";

import { sourceControlClients } from "./sourceControlClients.ts";

interface ChangeRequestProject {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
}

/** The project whose own repository holds the change request, not just one on its host. */
export function findProjectForChangeRequest<Project extends ChangeRequestProject>(
  projects: ReadonlyArray<Project>,
  link: ChangeRequestLink,
): Project | undefined {
  return projects.find((project) => {
    const identity = project.repositoryIdentity;
    return (
      identity?.provider !== undefined &&
      sourceControlClients.get(identity.provider).isChangeRequestInRepository(identity, link)
    );
  });
}

/** Prefers the project checked out from the link's repository, else lends any project on its host. */
export function findProjectOnChangeRequestHost<Project extends ChangeRequestProject>(
  projects: ReadonlyArray<Project>,
  link: ChangeRequestLink,
): Project | undefined {
  return (
    findProjectForChangeRequest(projects, link) ??
    projects.find((project) => {
      const identity = project.repositoryIdentity;
      return (
        identity?.provider !== undefined &&
        sourceControlClients.get(identity.provider).canReadChangeRequestOnHost(identity, link)
      );
    })
  );
}

/**
 * Where every client opens a change request link in the app, or null for the browser. A link
 * opened into a pull request view may borrow any project on its host, so a mirror's or a
 * sibling repository's link still opens in the app.
 */
export function resolveChangeRequestLinkTarget<Project extends ChangeRequestProject>({
  url,
  projects,
  configLoaded,
  environmentId,
  projectId,
  primaryEnvironmentId,
  lendHostProject,
}: {
  url: string;
  projects: ReadonlyArray<Project>;
  configLoaded: (environmentId: EnvironmentId) => boolean;
  /** The link's own environment; without one, any environment that reads change requests. */
  environmentId?: EnvironmentId | undefined;
  /** The project the link came from, tried first. */
  projectId?: ProjectId | undefined;
  primaryEnvironmentId?: EnvironmentId | null | undefined;
  lendHostProject: boolean;
}): {
  readonly project: Project;
  readonly repository: string;
  readonly number: number;
  readonly host?: string;
} | null {
  const link = sourceControlClients.parseChangeRequestUrl(url)?.link;
  if (link === undefined) return null;
  // Matching remotes do not make project ids usable outside the link's environment.
  const candidates = (
    environmentId === undefined
      ? projects.filter((project) => configLoaded(project.environmentId))
      : projects.filter((project) => project.environmentId === environmentId)
  ).sort(
    (left, right) =>
      Number(right.id === projectId) - Number(left.id === projectId) ||
      Number(right.environmentId === primaryEnvironmentId) -
        Number(left.environmentId === primaryEnvironmentId),
  );
  const project =
    findProjectForChangeRequest(candidates, link) ??
    (lendHostProject
      ? (findProjectOnChangeRequestHost(candidates, link) ??
        // A folder of several repositories has no remote of its own; the server reads its
        // pull requests through its tracked folders.
        candidates.find((candidate) => candidate.id === projectId && !candidate.repositoryIdentity))
      : undefined);
  if (project === undefined || !configLoaded(project.environmentId)) return null;
  return {
    project,
    repository: link.repository,
    number: link.number,
    host: link.authority ?? link.host,
  };
}

export function resolvePullRequestPreviewTarget({
  environmentId,
  projects,
  pullRequestsEnabled,
  url,
  projectId,
  lendHostProject = false,
}: {
  environmentId: EnvironmentId | null;
  projects: ReadonlyArray<ChangeRequestProject>;
  pullRequestsEnabled: boolean;
  url: string;
  projectId?: ProjectId | undefined;
  lendHostProject?: boolean | undefined;
}): { environmentId: EnvironmentId; input: PullRequestRef } | null {
  if (!pullRequestsEnabled || environmentId === null) return null;
  const parsed = sourceControlClients.parseChangeRequestUrl(url)?.link;
  if (parsed === undefined) return null;
  const candidates = projects
    .filter((candidate) => candidate.environmentId === environmentId)
    .sort((left, right) => Number(right.id === projectId) - Number(left.id === projectId));
  const ownProject = findProjectForChangeRequest(candidates, parsed);
  const project =
    ownProject ??
    (lendHostProject ? findProjectOnChangeRequestHost(candidates, parsed) : undefined) ??
    candidates.find((candidate) => candidate.id === projectId && !candidate.repositoryIdentity);
  if (project === undefined) return null;
  return {
    environmentId,
    input: {
      projectId: project.id,
      host: parsed.authority ?? parsed.host,
      repository:
        (ownProject === undefined
          ? null
          : sourceControlClients.repositorySelector(ownProject.repositoryIdentity)) ??
        parsed.repository,
      number: parsed.number,
    },
  };
}

function trimmedRepositoryPath(path: string): string {
  return canonicalRepositoryPath(path.replace(/^\/+|\/+$/g, ""));
}

function webUrlRepositoryPath(webUrl: string | undefined): string | null {
  if (webUrl === undefined) return null;
  try {
    const path = trimmedRepositoryPath(new URL(webUrl).pathname);
    return path === "" ? null : path;
  } catch {
    return null;
  }
}

/** The project host's browser URL for one of its change requests, before its detail loads. */
export function projectChangeRequestUrl(
  identity: RepositoryIdentity | null | undefined,
  repository: string,
  number: number,
): string | null {
  if (identity?.provider === undefined) return null;
  const [host, ...path] = identity.canonicalKey.split("/");
  if (!host) return null;
  // The RPC selector can be shorter than the browser path (Azure's `web` for
  // `org/project/_git/web`), so the project's own repository uses its full key. A host
  // mounted under a path prefix names it with that prefix, which only its webUrl carries.
  const ownRepository =
    sourceControlClients.repositorySelector(identity)?.toLowerCase() === repository.toLowerCase() ||
    webUrlRepositoryPath(identity.webUrl) === trimmedRepositoryPath(repository);
  return sourceControlClients.get(identity.provider).changeRequestUrl({
    host,
    repository: ownRepository ? path.join("/") : repository,
    number,
    remoteUrl: identity.locator.remoteUrl.trim(),
    ...(ownRepository && identity.webUrl !== undefined ? { webUrl: identity.webUrl } : {}),
  });
}

/**
 * The provider that serves a reference and its page there. A reference naming another host than
 * the project's (a TanStack Source PR in a GitHub checkout) belongs to that host, not the project.
 */
export function pullRequestReferenceHostTarget(
  reference: Pick<PullRequestRef, "host" | "repository" | "number">,
  identity: RepositoryIdentity | null | undefined,
): { readonly provider: SourceControlProviderKind | undefined; readonly url: string | null } {
  // Only a forge's public host can be foreign: a self-hosted host has no public definition, and
  // stays the project's.
  const definition =
    reference.host === undefined
      ? undefined
      : sourceControlClients.findByPublicHost(reference.host);
  if (
    reference.host === undefined ||
    !definition ||
    (definition.kind === identity?.provider &&
      sourceControlClients.changeRequestHost(identity, definition.kind) === definition.publicHost)
  ) {
    return {
      provider: identity?.provider,
      url: projectChangeRequestUrl(identity, reference.repository, reference.number),
    };
  }
  return {
    provider: definition.kind,
    url: definition.changeRequestUrl({
      host: reference.host,
      repository: reference.repository,
      number: reference.number,
    }),
  };
}

export function projectCommitUrl(
  identity: RepositoryIdentity | null | undefined,
  sha: string,
): string | null {
  if (identity?.provider === undefined) return null;
  const [host, ...path] = identity.canonicalKey.split("/");
  if (!host) return null;
  return (
    sourceControlClients.get(identity.provider).commitUrl?.({
      host,
      repository: path.join("/"),
      sha,
      remoteUrl: identity.locator.remoteUrl.trim(),
      ...(identity.webUrl !== undefined ? { webUrl: identity.webUrl } : {}),
    }) ?? null
  );
}

const RADICLE_PATCH_ID_CANDIDATE = /\b[0-9a-f]{7,40}\b/u;
const RADICLE_PATCH_ID_EXACT = /^[0-9a-f]{7,40}$/u;
const RADICLE_PATCH_URL_ID = /\/patches\/([0-9a-f]{10,40})\/?$/u;
const RADICLE_PATCH_PREFIX_LENGTH = 10;
const RADICLE_LINKIFY_TOKEN =
  /(?:^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\1[ \t]*(?=\n|$)|$))|!?\[(?:[^\]\\]|\\.|\[[^\]]*\])*\]\((?:[^)\\]|\\.)*\)|<(?:https?:\/\/[^>]+|[a-zA-Z][^>]*)>|https?:\/\/[^\s<>()[\]"']+|(`+)([^`]*?)\2|([0-9a-f]{7,40})/gmu;
const PATCH_ID_LEFT_BOUNDARY = /[0-9A-Za-z/_.-]/u;
const PATCH_ID_RIGHT_BOUNDARY = /[0-9A-Za-z/_-]/u;

/** Cheap pre-filter so messages without a 7+ hex ID skip subscribing to thread pull requests. */
export function hasRadiclePatchIdCandidate(markdown: string): boolean {
  return RADICLE_PATCH_ID_CANDIDATE.test(markdown);
}

/**
 * Turns bare or inline-code Radicle patch IDs (7-40 hex chars) into clickable links when they
 * unambiguously match a Radicle patch linked on the thread, leaving commit SHAs, fenced code
 * blocks, and existing links alone.
 */
export function linkifyLinkedRadiclePatchIds(
  markdown: string,
  pullRequests:
    | ReadonlyArray<Pick<ThreadPullRequestLink, "host" | "number" | "url" | "source">>
    | null
    | undefined,
): string {
  if (!pullRequests || pullRequests.length === 0 || !RADICLE_PATCH_ID_CANDIDATE.test(markdown)) {
    return markdown;
  }
  const byPrefix = new Map<
    string,
    { readonly prefix: string; readonly url: string; readonly fullId: string | null }
  >();
  for (const link of pullRequests) {
    if (link.source === "stack-dismissed" || link.host !== "radicle") continue;
    const prefix = link.number.toString(16).padStart(RADICLE_PATCH_PREFIX_LENGTH, "0");
    if (byPrefix.has(prefix)) continue;
    const fullId = RADICLE_PATCH_URL_ID.exec(link.url)?.[1] ?? null;
    byPrefix.set(prefix, { prefix, url: link.url, fullId });
  }
  if (byPrefix.size === 0) return markdown;
  const entries = [...byPrefix.values()];

  const resolveUrl = (hex: string): string | null => {
    if (hex.length >= RADICLE_PATCH_PREFIX_LENGTH) {
      const entry = byPrefix.get(hex.slice(0, RADICLE_PATCH_PREFIX_LENGTH));
      if (entry === undefined) return null;
      if (entry.fullId !== null && !entry.fullId.startsWith(hex)) return null;
      return entry.url;
    }
    const matches = entries.filter((entry) => entry.prefix.startsWith(hex));
    return matches.length === 1 ? matches[0]!.url : null;
  };

  let changed = false;
  const rewritten = markdown.replace(
    RADICLE_LINKIFY_TOKEN,
    (
      match,
      _fence: string | undefined,
      inlineTicks: string | undefined,
      inlineCode: string | undefined,
      bareHex: string | undefined,
      offset: number,
    ) => {
      if (inlineTicks !== undefined && inlineCode !== undefined) {
        if (!RADICLE_PATCH_ID_EXACT.test(inlineCode)) return match;
        const url = resolveUrl(inlineCode);
        if (url === null) return match;
        changed = true;
        return `[${match}](${url})`;
      }
      if (bareHex !== undefined) {
        const before = offset > 0 ? markdown[offset - 1] : undefined;
        const after = markdown[offset + match.length];
        const afterNext = markdown[offset + match.length + 1];
        if (before !== undefined && PATCH_ID_LEFT_BOUNDARY.test(before)) return match;
        if (
          after !== undefined &&
          (PATCH_ID_RIGHT_BOUNDARY.test(after) ||
            (after === "." && afterNext !== undefined && /[0-9A-Za-z]/u.test(afterNext)))
        ) {
          return match;
        }
        const url = resolveUrl(bareHex);
        if (url === null) return match;
        changed = true;
        return `[${bareHex}](${url})`;
      }
      return match;
    },
  );
  return changed ? rewritten : markdown;
}

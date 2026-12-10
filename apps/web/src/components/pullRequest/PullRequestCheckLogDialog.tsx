import { DEFAULT_CHECK_LOG_TAIL_LINES } from "@t3tools/client-runtime/pull-request-checks";
import type { EnvironmentId, PullRequestCheck, PullRequestRef } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { PullRequestCheckStatusIcon, pullRequestCheckStatusLabel } from "./pullRequestPresentation";

const CHECK_LOG_CLIPBOARD_TARGET = {
  target: "check log",
  unavailableMessage: msg("Clipboard API is unavailable while copying check log."),
  failureMessage: msg("Failed to copy check log to the clipboard."),
} as const;

function CheckLogDialogContent({
  environmentId,
  reference,
  check,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly check: PullRequestCheck;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    pullRequestEnvironment.checkLogs({
      environmentId,
      input: {
        ...reference,
        check: check.name,
        ...(check.url === null ? {} : { checkUrl: check.url }),
        tailLines: DEFAULT_CHECK_LOG_TAIL_LINES,
      },
    }),
    resolve,
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: CHECK_LOG_CLIPBOARD_TARGET,
    onError: (error) => {
      toastManager.add({ type: "error", title: error.message });
    },
  });
  const entry = query.data?.logs[0] ?? null;
  const logText = entry?.log ?? null;
  const statusLabel = pullRequestCheckStatusLabel(check, resolve);
  const logPath = check.url?.startsWith("file://") ? check.url.slice("file://".length) : check.url;

  return (
    <DialogPopup className="max-h-[85dvh] sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2 pr-8 text-base">
            <PullRequestCheckStatusIcon status={check.status} />
            <span className="min-w-0 truncate">{check.name}</span>
            <span className="shrink-0 font-normal text-xs text-muted-foreground">
              {statusLabel}
            </span>
          </span>
        </DialogTitle>
        {logPath ? (
          <DialogDescription>
            <code className="block truncate font-mono text-xs">{logPath}</code>
          </DialogDescription>
        ) : null}
      </DialogHeader>
      <DialogPanel>
        {query.error !== null ? (
          <p className="text-destructive text-xs">{query.error}</p>
        ) : query.isPending && query.data === null ? (
          <p className="text-muted-foreground text-xs">
            <T>Loading check log…</T>
          </p>
        ) : entry === null ? (
          <p className="text-muted-foreground text-xs">
            <T>No log returned for this check.</T>
          </p>
        ) : logText === null ? (
          <p className="text-muted-foreground text-xs">
            {entry.detail ?? gt`No log is available for this check.`}
          </p>
        ) : (
          <div className="space-y-2">
            {entry.truncated ? (
              <p className="text-muted-foreground text-xs">
                <T>Showing the end of the log.</T>
              </p>
            ) : null}
            <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-5 text-foreground">
              {logText}
            </pre>
          </div>
        )}
      </DialogPanel>
      <DialogFooter>
        {logText !== null ? (
          <Button size="sm" variant="outline" onClick={() => copyToClipboard(logText)}>
            {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            {isCopied ? gt`Copied` : gt`Copy log`}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={query.isPending} onClick={query.refresh}>
          <RefreshCwIcon className="size-3.5" />
          <T context="verb, button">Refresh</T>
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          <T context="button, closes the dialog">Close</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

export function PullRequestCheckLogDialog({
  environmentId,
  reference,
  check,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly check: PullRequestCheck | null;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      open={check !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {check === null ? null : (
        <CheckLogDialogContent
          environmentId={environmentId}
          reference={reference}
          check={check}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

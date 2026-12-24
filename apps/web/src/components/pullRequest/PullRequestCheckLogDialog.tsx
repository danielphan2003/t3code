import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestCheck, PullRequestRef } from "@t3tools/contracts/pullRequest";
import { msg, T, useGT, useMessages } from "gt-react";
import { CopyIcon, RefreshCwIcon } from "lucide-react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { PullRequestCheckStatusIcon, pullRequestCheckStatusLabel } from "./pullRequestPresentation";

const CHECK_LOG_TAIL_LINES = 500;

export function PullRequestCheckLogDialog({
  open,
  onOpenChange,
  environmentId,
  reference,
  check,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  check: PullRequestCheck | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    open && check !== null
      ? pullRequestEnvironment.checkLogs({
          environmentId,
          input: { ...reference, check: check.name, tailLines: CHECK_LOG_TAIL_LINES },
        })
      : null,
    resolve,
  );
  const entry = query.data?.logs?.[0] ?? null;
  const logText = entry?.log ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {check ? <PullRequestCheckStatusIcon status={check.status} /> : null}
            <span className="min-w-0 truncate">{check?.name ?? gt`Check log`}</span>
          </DialogTitle>
          {check ? (
            <DialogDescription>
              <span>{pullRequestCheckStatusLabel(check, resolve)}</span>
              {check.description ? <span className="ms-2">{check.description}</span> : null}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          {query.isPending && query.data === null ? (
            <p className="text-muted-foreground text-xs">
              <T>Loading check log…</T>
            </p>
          ) : query.error !== null && query.data === null ? (
            <p className="text-destructive text-xs">{query.error}</p>
          ) : entry === null ? (
            <p className="text-muted-foreground text-xs">
              <T>No log is available for this check.</T>
            </p>
          ) : logText === null ? (
            <p className="text-muted-foreground text-xs">
              {entry.detail ?? gt`No log is available for this check.`}
            </p>
          ) : (
            <div className="space-y-2">
              {entry.truncated ? (
                <p className="text-muted-foreground text-xs">
                  <T>Showing the tail of the log.</T>
                </p>
              ) : null}
              <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words select-text">
                {logText.length > 0 ? logText : gt`Log is empty.`}
              </pre>
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button
            size="sm"
            variant="outline"
            disabled={query.isPending}
            onClick={() => query.refresh()}
          >
            <RefreshCwIcon className={cn("size-3.5", query.isPending && "animate-spin")} />
            <T context="verb, button">Refresh</T>
          </Button>
          {logText !== null && logText.length > 0 ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void writeTextToClipboard(logText, {
                  target: "check log",
                  unavailableMessage: msg("Clipboard API is unavailable while copying check log."),
                  failureMessage: msg("Failed to copy check log to the clipboard."),
                });
              }}
            >
              <CopyIcon className="size-3.5" />
              <T context="verb, button">Copy log</T>
            </Button>
          ) : null}
          <DialogClose render={<Button size="sm" variant="secondary" />}>
            <T>Close</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

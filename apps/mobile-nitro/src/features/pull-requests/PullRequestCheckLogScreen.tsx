import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_CHECK_LOG_TAIL_LINES } from "@t3tools/client-runtime/pull-request-checks";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { formatQueryError, pullRequests } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { pullRequestTarget } from "./pullRequestDiff.ts";

export function PullRequestCheckLogScreen() {
  const theme = useTheme();
  const m = useMessages();
  const params = useRoute().params as DetailRoutes["PullRequestCheckLog"];
  const target = pullRequestTarget(params);
  const queryAtom = pullRequests.checkLogs({
    environmentId: target.environmentId,
    input: {
      ...target.input,
      check: params.checkName,
      checkUrl: params.checkUrl,
      tailLines: DEFAULT_CHECK_LOG_TAIL_LINES,
    },
  });
  const result = useAtomValue(queryAtom);
  const data = AsyncResult.getOrElse(result, () => null);
  const error = result._tag === "Failure" && data === null ? formatQueryError(result.cause) : null;
  const entry = data?.logs[0] ?? null;
  const logText = entry?.log ?? null;
  const logPath = params.checkUrl.startsWith("file://")
    ? params.checkUrl.slice("file://".length)
    : params.checkUrl;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: params.checkName, subtitle: `#${params.number}` }}
        actions={{
          items: [
            ...(logText === null
              ? []
              : [
                  {
                    id: "copy-log",
                    title: m(msg("Copy log")),
                    systemImage: "doc.on.doc",
                  },
                ]),
            {
              id: "refresh-log",
              title: m(msg({ context: "verb, button" })`Refresh`),
              systemImage: "arrow.clockwise",
            },
          ],
          onSelect: (id) => {
            if (id === "copy-log" && logText !== null) {
              copyText(logText);
            } else if (id === "refresh-log") {
              appAtomRegistry.refresh(queryAtom);
            }
          },
        }}
      />
      <ScrollPage gap={12} paddingTop={12} paddingBottom={24} paddingHorizontal={16}>
        <Text key="path" fontSize={12} color={theme.secondary} numberOfLines={0}>
          {logPath}
        </Text>
        {error !== null ? (
          <ListMessage key="error" icon="exclamationmark.triangle" title={error} />
        ) : data === null && AsyncResult.isWaiting(result) ? (
          <ListMessage key="loading" icon="ellipsis" title={m(msg("Loading check log…"))} />
        ) : entry === null ? (
          <ListMessage
            key="empty"
            icon="doc.text"
            title={m(msg("No log returned for this check."))}
          />
        ) : logText === null ? (
          <ListMessage
            key="detail"
            icon="doc.text"
            title={entry.detail ?? m(msg("No log is available for this check."))}
          />
        ) : (
          <View key="log" layout={{ gap: 8 }}>
            {entry.truncated ? (
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {m(msg("Showing the end of the log."))}
              </Text>
            ) : null}
            <View
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 10, paddingBottom: 10 }}
              style={{ background: theme.groupedCard, cornerRadius: 12 }}
            >
              <Text fontSize={12} color={theme.foreground} numberOfLines={0}>
                {logText}
              </Text>
            </View>
          </View>
        )}
      </ScrollPage>
    </View>
  );
}

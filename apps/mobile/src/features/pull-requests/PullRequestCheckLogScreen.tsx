import { DEFAULT_CHECK_LOG_TAIL_LINES } from "@t3tools/client-runtime/pull-request-checks";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import { T, useGT } from "gt-react-native";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { NativeScrollViewMarker as ScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { composerPullRequests } from "../../state/pull-requests";
import { useEnvironmentQuery } from "../../state/query";
import { pullRequestTarget, type PullRequestParams } from "./usePullRequestDiff";

export function PullRequestCheckLogScreen({
  route,
}: StaticScreenProps<
  PullRequestParams & {
    readonly checkName: string;
    readonly checkUrl: string;
  }
>) {
  const params = route.params;
  const navigation = useNavigation();
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const target = pullRequestTarget(params);
  const query = useEnvironmentQuery(
    composerPullRequests.checkLogs({
      environmentId: target.environmentId,
      input: {
        ...target.input,
        check: params.checkName,
        checkUrl: params.checkUrl,
        tailLines: DEFAULT_CHECK_LOG_TAIL_LINES,
      },
    }),
  );
  const entry = query.data?.logs[0] ?? null;
  const logText = entry?.log ?? null;
  const logPath = params.checkUrl.startsWith("file://")
    ? params.checkUrl.slice("file://".length)
    : params.checkUrl;

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={params.checkName}
        subtitle={`#${params.number}`}
        onBack={() => navigation.goBack()}
        actions={[
          ...(logText !== null
            ? [
                {
                  accessibilityLabel: gt`Copy log`,
                  icon: "doc.on.doc" as const,
                  onPress: () => void Clipboard.setStringAsync(logText),
                },
              ]
            : []),
          {
            accessibilityLabel: gt({ context: "verb, button" })`Refresh`,
            icon: "arrow.clockwise" as const,
            disabled: query.isPending,
            onPress: query.refresh,
          },
        ]}
      />
      <ScrollViewMarker style={{ flex: 1 }}>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            padding: 16,
            paddingBottom: Math.max(insets.bottom, 24),
            gap: 12,
          }}
        >
          <Text selectable className="font-mono text-xs text-foreground-muted">
            {logPath}
          </Text>
          {query.error !== null ? (
            <Text className="text-xs text-destructive">{query.error}</Text>
          ) : query.isPending && query.data === null ? (
            <AppActivityIndicator />
          ) : entry === null ? (
            <Text className="text-xs text-foreground-muted">
              <T>No log returned for this check.</T>
            </Text>
          ) : logText === null ? (
            <Text className="text-xs text-foreground-muted">
              {entry.detail ?? gt`No log is available for this check.`}
            </Text>
          ) : (
            <>
              {entry.truncated ? (
                <Text className="text-xs text-foreground-muted">
                  <T>Showing the end of the log.</T>
                </Text>
              ) : null}
              <Text selectable className="font-mono text-xs leading-5 text-foreground">
                {logText}
              </Text>
            </>
          )}
        </ScrollView>
      </ScrollViewMarker>
    </View>
  );
}

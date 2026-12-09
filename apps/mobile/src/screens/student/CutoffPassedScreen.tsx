import { useMemo } from "react";
import { Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { StudentStackParamList } from "../../navigation/StudentNavigator";
import { ActionBar, Button, Gutter, Screen, ScreenBody, TopBar } from "../../components/v6";
import { Illustration } from "../../components/v7/Illustration";
import { formatFullDay, isStandardRunDay, upcomingRunDays } from "../../lib/pricing";

/**
 * Shown once ordering for a Standard run has closed (6pm the evening before).
 *
 * Nothing has gone wrong here, so there is no warning colour and no alert
 * glyph — v5 dressed this as an error state with an amber panel. It is a
 * schedule, stated plainly, with the two real options underneath.
 */
export function CutoffPassedScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<StudentStackParamList>>();
  const nextRun = useMemo(() => upcomingRunDays(new Date(), 1)[0], []);
  // The first Priority day from today: any day that isn't a Standard run.
  const priorityDay = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    while (isStandardRunDay(d)) d.setDate(d.getDate() + 1);
    return d;
  }, []);

  return (
    <Screen narrow>
      <TopBar onBack={() => navigation.goBack()} />

      <ScreenBody bottomInset={16}>
        <Gutter className="pt-8">
          <View className="mb-4 items-center">
            <Illustration name="pillow" width={220} height={150} />
          </View>
          <Text accessibilityRole="header" className="mb-2 font-display text-heading text-ink">
            Today's Wave has left
          </Text>
          <Text className="mb-8 font-sans text-body text-muted">
            Standard orders close at 6pm the evening before a run. The next Standard run is{" "}
            {nextRun ? formatFullDay(nextRun) : "coming up"}.
          </Text>

          <View className="rounded-card border border-hairline bg-surface p-5">
            <Text className="mb-1 font-sans-bold text-body text-ink">Need it sooner?</Text>
            <Text className="font-sans text-body text-ink">
              Priority delivery runs on the other days. We send you a price, and you pay only if you accept it.
              Subject to availability.
            </Text>
          </View>
        </Gutter>
      </ScreenBody>

      <ActionBar>
        <View className="gap-2">
          <Button
            label="Ask for a Priority price"
            onPress={() => navigation.navigate("PickupRequest", { scheduledDate: priorityDay.toISOString() })}
          />
          <Button
            label="Wait for the next run"
            variant="quiet"
            onPress={() => navigation.navigate("Tabs", { screen: "Home" })}
          />
        </View>
      </ActionBar>
    </Screen>
  );
}

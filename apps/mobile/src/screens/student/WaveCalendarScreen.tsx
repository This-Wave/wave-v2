import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { StudentStackParamList } from "../../navigation/StudentNavigator";
import { ActionBar, Button, Gutter, Screen, ScreenBody, TopBar } from "../../components/v6";
import { CUTOFF_HOUR, isStandardRunDay, upcomingRunDays } from "../../lib/pricing";
import { runCutoff } from "@wave/shared";

type Nav = NativeStackNavigationProp<StudentStackParamList>;

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * Pick the day, then the service (canvas v8, 2026-12-09).
 *
 * Standard runs Monday, Wednesday and Saturday at fixed prices and closes 6pm the
 * evening before, so the next runs come first as big choices (Hick's law),
 * each with its closing time. Every other day is Priority, priced by quote,
 * in a smaller row below.
 */
export function WaveCalendarScreen() {
  const navigation = useNavigation<Nav>();
  const now = useMemo(() => new Date(), []);
  const runs = useMemo(() => upcomingRunDays(now, 3), [now]);
  const priority = useMemo(() => {
    const out: Date[] = [];
    for (let i = 0; out.length < 8 && i < 21; i++) {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() + i);
      if (!isStandardRunDay(d)) out.push(d);
    }
    return out;
  }, [now]);
  const [selected, setSelected] = useState<Date | null>(() => runs[0] ?? null);
  const closes = (d: Date) => {
    const c = runCutoff(d);
    const rel = sameDay(c, now) ? "today" : sameDay(c, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)) ? "tomorrow" : WEEKDAY[c.getDay()];
    return `Order by ${rel} ${CUTOFF_HOUR > 12 ? CUTOFF_HOUR - 12 : CUTOFF_HOUR}${CUTOFF_HOUR >= 12 ? "pm" : "am"}`;
  };

  return (
    <Screen narrow>
      <TopBar onBack={() => navigation.goBack()} />

      <ScreenBody bottomInset={16}>
        <Gutter>
          <Text accessibilityRole="header" className="mb-6 font-display text-heading text-ink">
            When do you need it?
          </Text>

          <Text className="mb-3 font-sans-bold text-body text-ink">Standard · fixed price</Text>
          <View accessibilityRole="radiogroup" className="mb-8 gap-2.5">
            {runs.map((d) => (
              <DayOption
                key={d.toISOString()}
                title={`${WEEKDAY_FULL[d.getDay()]} ${d.getDate()} ${MONTH[d.getMonth()]}`}
                meta={closes(d)}
                selected={!!selected && sameDay(selected, d)}
                onPress={() => setSelected(d)}
              />
            ))}
          </View>

          <Text className="mb-1 font-sans-bold text-body text-ink">Priority · we quote</Text>
          <Text className="mb-3 font-sans text-meta text-muted">Subject to availability</Text>
          <View accessibilityRole="radiogroup" className="flex-row flex-wrap" style={{ marginHorizontal: -4 }}>
            {priority.map((d) => {
              const isOn = !!selected && sameDay(selected, d);
              return (
                <View key={d.toISOString()} style={{ width: "25%", padding: 4 }}>
                  <Pressable
                    onPress={() => setSelected(d)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: isOn }}
                    accessibilityLabel={`Priority, ${WEEKDAY_FULL[d.getDay()]} ${d.getDate()} ${MONTH[d.getMonth()]}`}
                    className={`h-16 items-center justify-center rounded-card active:opacity-80 ${
                      isOn ? "bg-ink" : "border border-hairline bg-surface"
                    }`}
                  >
                    <Text className={`font-sans text-meta ${isOn ? "text-white" : "text-muted"}`}>
                      {sameDay(d, now) ? "Today" : WEEKDAY[d.getDay()]}
                    </Text>
                    <Text className={`font-sans-bold text-subheading ${isOn ? "text-white" : "text-ink"}`}>
                      {d.getDate()}
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        </Gutter>
      </ScreenBody>

      <ActionBar>
        <Button
          label="Continue"
          disabled={!selected}
          onPress={() =>
            selected &&
            navigation.navigate("ChooseService", {
              scheduledDate: selected.toISOString(),
              isSpecialOrder: false,
            })
          }
        />
      </ActionBar>
    </Screen>
  );
}

function DayOption({
  title,
  meta,
  selected,
  onPress,
}: {
  title: string;
  meta: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={`${title}, ${meta}`}
      className={`flex-row items-center gap-3.5 rounded-card border border-hairline bg-surface p-4 active:opacity-90 ${
        selected ? "border-2 border-ink" : "border border-hairline"
      }`}
    >
      <View
        className={`h-[22px] w-[22px] items-center justify-center rounded-pill ${
          selected ? "border-[7px] border-ink" : "border-2 border-icon"
        }`}
      />
      <View className="flex-1">
        <Text className="font-sans-bold text-ui text-ink">{title}</Text>
        <Text className="mt-0.5 font-sans text-body text-muted">{meta}</Text>
      </View>
    </Pressable>
  );
}

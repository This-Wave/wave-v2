import { useMemo, useState } from "react";
import { usePickupPointStore } from "../../store/pickupPointStore";
import { GuestAccountSheet } from "../../components/GuestAccountSheet";
import type { ResumeTarget } from "../../store/authStore";
import { Platform, Pressable, Text, View } from "react-native";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { StudentStackParamList } from "../../navigation/StudentNavigator";
import { ActionBar, Button, Field, Gutter, PhoneField, Screen, ScreenBody, Sheet, TopBar } from "../../components/v6";
import { CalendarIcon, CheckIcon, GiftIcon, ChevronDownIcon, ChevronRightIcon, PinDotIcon, UserIcon } from "../../components/icons";
import { RouteLine } from "../../components/v7/Signature";
import { colors } from "../../theme/tokens";
import { pickupFeeFor, useCheckpoints, usePricing, type SizePrice } from "../../lib/checkpoints";
import { checkPromoCode, useCreateOrder, useMyOrders } from "../../lib/orders";
import { PromoBox } from "../../components/v7/PromoBox";
import { SizeBadge } from "../../components/v7/SizeBadge";
import { useLayout } from "../../hooks/useLayout";
import { useIsGuest, useViewerUniversityId } from "../../store/authStore";
import {
  BULKY_SIZE,
  DEFAULT_SCHEDULE,
  DEFAULT_DELIVERY_FEE_GHS,
  DEFAULT_FIRST_ORDER_PROMO_PCT,
  FIRST_ORDER_PROMO_CODE,
  SIZE_INFO,
  WAREHOUSE_ZONE_CODE,
  normalizeGhanaLocalDigits,
  normalizePromoCode,
  upcomingPriorityDays,
  upcomingStandardRuns,
  type DeliveryCategory,
  type PackageSize,
} from "@wave/shared";
import { deliveryDayFor, formatFullDay, formatGhs, formatGhsCompact, isStandardRunDay, toApiDate } from "../../lib/pricing";
import { Rise } from "../../components/v7/Illustration";

type Route = RouteProp<StudentStackParamList, "PickupRequest">;
type Step = 0 | 1 | 2 | 3;
const HANDOVER = ["Meet outside", "At the door", "Leave with security"] as const;
type Kind = "accra" | "shein";
type SizeChoice = PackageSize | typeof BULKY_SIZE;
/** The shared schedule helpers count in UTC days; the app's calendar is local. */
const localDay = (d: Date) => new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/** Phonebook picker: the web Contact Picker API (Android Chrome). Absent on iPhone Safari. */
type ContactsNav = Navigator & { contacts?: { select: (props: string[], opts?: { multiple?: boolean }) => Promise<{ name?: string[]; tel?: string[] }[]> } };
function contactsSupported(): boolean {
  return Platform.OS === "web" && typeof navigator !== "undefined" && !!(navigator as ContactsNav).contacts?.select;
}
async function pickContact(): Promise<{ name: string; phone: string } | null> {
  try {
    const [c] = (await (navigator as ContactsNav).contacts!.select(["name", "tel"], { multiple: false })) ?? [];
    if (!c) return null;
    return { name: c.name?.[0] ?? "", phone: (c.tel?.[0] ?? "").replace(/[^\d+]/g, "") };
  } catch {
    return null;
  }
}

/**
 * v7 Send a package (owner, 2026-11-26: "the Uber way"). The student is always
 * the receiver, so the four steps collect the SENDER: who they are (from
 * contacts or typed), where to collect (Accra zone dropdown, building, floor,
 * landmark, how they hand it over, instructions), what it is (size sets the
 * price; no zone pricing since 2026-12-07) and a review. One job per step (Hick), a
 * progress bar (goal-gradient), the button always at the bottom (Fitts).
 */
export function PickupRequestScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<StudentStackParamList>>();
  const { params } = useRoute<Route>();
  const viewerUniversityId = useViewerUniversityId();
  const { data: checkpoints } = useCheckpoints(viewerUniversityId);
  const { data: pricing } = usePricing();
  const isGuest = useIsGuest();
  const createOrder = useCreateOrder();
  const { isDesktop } = useLayout();
  const { data: myOrders } = useMyOrders();

  const [step, setStep] = useState<Step>(0);
  const [accountPrompt, setAccountPrompt] = useState<ResumeTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<"zone" | "to" | "day" | null>(null);

  const [senderName, setSenderName] = useState(params?.senderName ?? "");
  const [senderPhone, setSenderPhone] = useState(
    params?.senderPhone ? normalizeGhanaLocalDigits(params.senderPhone).slice(0, 9) : "",
  );
  const [fromId, setFromId] = useState<string | null>(params?.fromId ?? null);
  const defaultTo = usePickupPointStore((st) => st.defaultId);
  const [toId, setToId] = useState<string | null>(params?.toId ?? defaultTo ?? null);
  const [building, setBuilding] = useState("");
  const [floor, setFloor] = useState("");
  const [landmark, setLandmark] = useState("");
  const [handover, setHandover] = useState<(typeof HANDOVER)[number]>("Meet outside");
  const [instructions, setInstructions] = useState("");
  const [size, setSize] = useState<SizeChoice | null>(null);
  // What they're ordering (owner, 2026-12-09): a parcel someone in Accra hands
  // over, or a SHEIN order they shipped to our Accra address (they buy, we carry).
  const [kind, setKind] = useState<Kind>("accra");
  const [sheinRef, setSheinRef] = useState("");
  const [sheinTracking, setSheinTracking] = useState("");
  // Standard: fixed price, Standard days only. Priority: any other day, priced
  // by quote, so nothing is charged until the student accepts it.
  const [category, setCategory] = useState<DeliveryCategory>(() =>
    params?.scheduledDate && !isStandardRunDay(new Date(params.scheduledDate)) ? "priority" : "standard",
  );
  const [description, setDescription] = useState(params?.description ?? "");
  const [dayIndex, setDayIndex] = useState(0);
  const [promo, setPromo] = useState<{ code: string; pct: number } | null>(
    params?.promoCode ? { code: params.promoCode, pct: DEFAULT_FIRST_ORDER_PROMO_PCT } : null,
  );
  const [promoError, setPromoError] = useState<string | null>(null);
  const [promoBusy, setPromoBusy] = useState(false);

  const schedule = pricing?.schedule ?? DEFAULT_SCHEDULE;
  const days = useMemo(
    () =>
      (category === "standard" ? upcomingStandardRuns(new Date(), 4, schedule) : upcomingPriorityDays(new Date(), 6, schedule)).map(localDay),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [category, schedule.standardDays.join(","), schedule.cutoffHour],
  );
  // A day picked on Home only holds if it fits the category chosen here.
  const chosenDate = params?.scheduledDate ? new Date(params.scheduledDate) : null;
  const chosenFits = !!chosenDate && days.some((d) => toApiDate(d) === toApiDate(chosenDate));
  const scheduled = chosenFits ? chosenDate : days[Math.min(dayIndex, days.length - 1)];
  const isSpecialOrder = false;
  const zonePoints = (checkpoints ?? []).filter((c) => c.zone);
  const warehouse = zonePoints.find((c) => c.zone?.code === WAREHOUSE_ZONE_CODE);
  const campusPoints = (checkpoints ?? []).filter((c) => !c.zone);
  const from = kind === "shein" ? warehouse : (zonePoints.find((c) => c.id === fromId) ?? zonePoints[0]);
  const to = campusPoints.find((c) => c.id === toId) ?? campusPoints[0];
  // The sender drops the parcel at the warehouse: no address questions to ask.
  const atWarehouse = from?.zone?.code === WAREHOUSE_ZONE_CODE;
  const sizes = (pricing?.sizes ?? SIZE_INFO.map((x): SizePrice => ({ key: x.key, label: x.label, price: x.defaultPrice }))).map((x) => {
    const info = SIZE_INFO.find((i) => i.key === x.key);
    return { ...x, nickname: x.nickname ?? info?.nickname, dims: x.dims ?? info?.dims, maxKg: x.maxKg ?? info?.maxKg };
  });
  const needsQuote = category === "priority" || size === BULKY_SIZE;
  const sizePrice = sizes.find((x) => x.key === size)?.price ?? null;
  const sizeName = size === BULKY_SIZE ? "Bulky" : sizes.find((x) => x.key === size)?.label;
  const baseFee = pricing?.baseFee ?? DEFAULT_DELIVERY_FEE_GHS;
  const fee = pickupFeeFor(baseFee, sizePrice);
  // What the student pays: the code comes off the delivery fee only. The server
  // prices the order again; this is the preview.
  const payable = promo ? Math.round(fee * (1 - promo.pct / 100) * 100) / 100 : fee;
  const priceText = needsQuote ? "Priced for you" : formatGhs(payable);

  async function applyPromo(raw: string) {
    setPromoError(null);
    const code = normalizePromoCode(raw);
    if (isGuest) {
      // A guest has no account to check against yet; the code rides along and
      // is checked when the order is created after sign-up.
      if (code === FIRST_ORDER_PROMO_CODE) setPromo({ code, pct: DEFAULT_FIRST_ORDER_PROMO_PCT });
      else setPromoError("That code doesn't exist.");
      return;
    }
    setPromoBusy(true);
    try {
      const res = await checkPromoCode(code);
      if (res.valid) setPromo({ code: res.code, pct: res.pct });
      else setPromoError(res.error);
    } catch {
      setPromoError("Couldn't check that code. Try again.");
    } finally {
      setPromoBusy(false);
    }
  }
  const promoBox = (
    <PromoBox
      applied={promo}
      error={promoError}
      busy={promoBusy}
      onApply={(c) => void applyPromo(c)}
      onRemove={() => setPromo(null)}
      note={isGuest ? "Checked when you sign in" : undefined}
    />
  );

  const senderOk =
    kind === "shein"
      ? !!warehouse && sheinRef.trim().length >= 4
      : senderName.trim().length >= 2 && senderPhone.replace(/\D/g, "").length >= 9;
  const pickupOk = !!from && !!to;
  const itemOk = !!size && description.trim().length >= 3 && !!scheduled;
  const canNext = [senderOk, pickupOk, itemOk, senderOk && pickupOk && itemOk][step];

  const pickupNotes = (
    kind === "shein"
      ? [`SHEIN order ${sheinRef.trim()}`, sheinTracking.trim() ? `Tracking ${sheinTracking.trim()}` : "", instructions.trim()]
      : atWarehouse
      ? ["Sender drops it at the Wave warehouse", instructions.trim()]
      : [
          [building.trim(), floor.trim() ? `floor ${floor.trim()}` : ""].filter(Boolean).join(", "),
          landmark.trim() ? `Landmark: ${landmark.trim()}` : "",
          `Handover: ${handover}`,
          instructions.trim(),
        ]
  )
    .filter(Boolean)
    .join(" · ")
    .slice(0, 300);

  async function pay() {
    if (!from || !to || !scheduled || !size) return;
    setError(null);
    if (isGuest) {
      setAccountPrompt({ route: "PickupRequest", params: { ...params, fromId: from.id, toId: to.id, description, promoCode: promo?.code } });
      return;
    }
    try {
      const order = await createOrder.mutateAsync({
        orderType: "pickup",
        originCheckpointId: from.id,
        checkpointId: to.id,
        itemDescription: description.trim(),
        ...(kind === "shein"
          ? { merchant: "shein" as const, externalRef: sheinRef.trim(), externalTracking: sheinTracking.trim() || undefined }
          : { senderName: senderName.trim(), senderPhone: `0${senderPhone}` }),
        pickupNotes: pickupNotes || undefined,
        packageSize: size,
        deliveryCategory: category,
        promoCode: needsQuote ? undefined : promo?.code,
        deliveryDay: deliveryDayFor(scheduled, isSpecialOrder),
        scheduledDate: toApiDate(scheduled),
        isSpecialOrder,
      });
      // A quoted order has nothing to pay yet: the order page shows "Getting
      // you a price", then the price to accept.
      if (needsQuote) navigation.replace("OrderTracking", { orderId: order.id });
      else navigation.replace("Payment", { orderId: order.id, totalAmount: Number(order.totalAmount) });
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      if (promo && msg && /code/i.test(msg)) {
        setPromo(null);
        setPromoError(msg);
        return;
      }
      setError(msg ?? "Couldn't create your delivery. Please try again.");
    }
  }

  const titles = [
    kind === "shein" ? "Your SHEIN order" : "Who's sending it?",
    kind === "shein" ? "Where you collect" : "Where do we collect?",
    "How big is it?",
    "Review",
  ];
  const back = () => (step === 0 ? navigation.goBack() : setStep((s) => (s - 1) as Step));
  const next = () => (step === 3 ? void pay() : setStep((s) => (s + 1) as Step));

  const kindBlock = (
    <View className="flex-row" style={{ gap: 10 }} accessibilityRole="radiogroup" accessibilityLabel="What are you ordering?">
      {(
        [
          { key: "accra", title: "From someone in Accra", body: "They hand it over" },
          { key: "shein", title: "A SHEIN order", body: "Shipped to our Accra address" },
        ] as const
      ).map((k) => {
        const on = kind === k.key;
        return (
          <Pressable
            key={k.key}
            onPress={() => setKind(k.key)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            className={`flex-1 rounded-card border-2 p-3.5 ${on ? "border-ink bg-wash" : "border-line bg-surface"}`}
          >
            <Text className="font-sans-bold text-body text-ink">{k.title}</Text>
            <Text className="mt-0.5 font-sans text-meta text-muted">{k.body}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  const sheinBlock = (
    <View style={{ gap: 16 }}>
      <View className="rounded-card border border-hairline bg-surface p-4" style={{ gap: 6 }}>
        <Text className="font-sans text-meta text-muted">Ship your SHEIN order to</Text>
        <Text className="font-sans-bold text-ui text-ink" selectable>Your name, c/o Ride the Wave</Text>
        <Text className="font-sans text-body text-ink" selectable>
          {warehouse?.description ?? warehouse?.name ?? "Our Accra address loads here"}
        </Text>
        <Text className="font-sans text-meta text-muted">Use your own phone number at SHEIN checkout.</Text>
      </View>
      <Field label="SHEIN order number" value={sheinRef} onChangeText={(t) => setSheinRef(t.slice(0, 40))} placeholder="GSH1234567890" maxLength={40} />
      <Field label="Tracking number (optional)" value={sheinTracking} onChangeText={setSheinTracking} placeholder="When SHEIN sends it" maxLength={60} />
    </View>
  );
  const categoryBlock = (
    <View className="flex-row" style={{ gap: 10 }} accessibilityRole="radiogroup" accessibilityLabel="Delivery">
      {(
        [
          { key: "standard", title: "Standard", body: "Mon, Wed and Sat · fixed price" },
          { key: "priority", title: "Priority", body: "Other days · we quote" },
        ] as const
      ).map((c) => {
        const on = category === c.key;
        return (
          <Pressable
            key={c.key}
            onPress={() => {
              setCategory(c.key);
              setDayIndex(0);
            }}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            className={`flex-1 rounded-card border-2 p-3.5 ${on ? "border-ink bg-wash" : "border-line bg-surface"}`}
          >
            <Text className="font-sans-bold text-body text-ink">{c.title}</Text>
            <Text className="mt-0.5 font-sans text-meta text-muted">{c.body}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  const sizeList = (
    <View style={{ gap: 8 }} accessibilityRole="radiogroup">
      {sizes.map((x) => {
        const on = size === x.key;
        return (
          <Pressable
            key={x.key}
            onPress={() => setSize(x.key)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={`${x.label}, ${x.nickname ?? ""}, ${x.dims ?? ""}, up to ${x.maxKg ?? ""} kilograms${category === "standard" ? `, ${formatGhs(x.price)}` : ""}`}
            className={`flex-row items-center gap-3 rounded-card border-2 px-4 py-3 ${on ? "border-ink bg-wash" : "border-line bg-surface"}`}
          >
            <SizeBadge size={x.key} selected={on} />
            <View className="flex-1">
              <Text className="font-sans-bold text-ui text-ink">
                {x.label}
                {x.nickname ? <Text className="font-sans text-body text-muted">  {x.nickname}</Text> : null}
              </Text>
              {x.dims ? <Text className="font-sans text-meta text-muted">{x.dims} · up to {x.maxKg} kg</Text> : null}
            </View>
            {category === "standard" ? <Text className="font-sans-bold text-ui text-ink">{formatGhs(x.price)}</Text> : null}
          </Pressable>
        );
      })}
      <Pressable
        onPress={() => setSize(BULKY_SIZE)}
        accessibilityRole="radio"
        accessibilityState={{ checked: size === BULKY_SIZE }}
        className={`flex-row items-center gap-3 rounded-card border-2 px-4 py-3 ${size === BULKY_SIZE ? "border-ink bg-wash" : "border-line bg-surface"}`}
      >
        <View className="flex-1">
          <Text className="font-sans-bold text-ui text-ink">Bigger or heavier</Text>
          <Text className="font-sans text-meta text-muted">Over 20 kg or a large box</Text>
        </View>
        <Text className="font-sans-bold text-body text-ink">We quote</Text>
      </Pressable>
    </View>
  );
  const dayRow = (
    <PickerRow
      icon={<CalendarIcon size={18} color={colors.ink} strokeWidth={1.9} />}
      label={category === "standard" ? "Standard run" : "Priority day"}
      value={scheduled ? formatFullDay(scheduled) : undefined}
      placeholder="Choose a day"
      onPress={() => setPicker("day")}
    />
  );
  const quoteNote = needsQuote ? (
    <View className="rounded-card bg-wash p-4">
      <Text className="font-sans-bold text-body text-ink">We'll send you a price</Text>
      <Text className="font-sans text-meta text-ink-700">Nothing to pay until you accept it. Subject to availability.</Text>
    </View>
  ) : null;

  const senderFields = (
              <View style={{ gap: 16 }}>
                {contactsSupported() ? (
                  <Button
                    label="Choose from contacts"
                    variant="ghost"
                    icon={<UserIcon size={20} color={colors.ink} strokeWidth={2} />}
                    onPress={() =>
                      void pickContact().then((c) => {
                        if (!c) return;
                        if (c.name) setSenderName(c.name);
                        if (c.phone) setSenderPhone(normalizeGhanaLocalDigits(c.phone).slice(0, 9));
                      })
                    }
                  />
                ) : null}
                <Field label="Sender's name" value={senderName} onChangeText={setSenderName} placeholder="Full name" maxLength={80} />
                <View>
                  {/* v7 canvas: +233 beside the number; stored as local digits. */}
                  <PhoneField label="Sender's phone" value={senderPhone} onChangeText={(d) => setSenderPhone(d.slice(0, 9))} />
                  <Text className="mt-2 font-sans text-meta text-muted">The rider calls this number to collect.</Text>
                </View>
              </View>
  );
  const senderBlock = (
    <View style={{ gap: 16 }}>
      {kindBlock}
      {kind === "shein" ? sheinBlock : senderFields}
    </View>
  );
  const collectBlock = kind === "shein" ? (
    <View style={{ gap: 16 }}>
      <Text className="font-sans text-body text-muted">We collect it from our Accra address when SHEIN delivers, and bring it to campus.</Text>
      <PickerRow
        icon={<PinDotIcon size={18} color={colors.ink} strokeWidth={1.9} />}
        label="You collect at"
        value={to?.name}
        placeholder="Choose a pickup point"
        onPress={() => setPicker("to")}
      />
    </View>
  ) : (
              <View style={{ gap: 16 }}>
                <View>
                  <Text className="mb-2 font-sans-bold text-body text-ink">Pickup area in Accra</Text>
                  <Pressable
                    onPress={() => setPicker("zone")}
                    accessibilityRole="button"
                    accessibilityLabel={`Pickup area: ${from?.name ?? "choose"}`}
                    className="min-h-[56px] flex-row items-center justify-between rounded-input border-2 border-line bg-surface px-4"
                  >
                    <Text className="font-sans-bold text-ui text-ink">{from?.name ?? "Choose an area"}</Text>
                    <ChevronDownIcon size={20} color={colors.ink} strokeWidth={2.2} />
                  </Pressable>
                </View>
                {atWarehouse ? (
                  <View className="rounded-card border border-hairline bg-surface px-4 py-3">
                    <Text className="font-sans-bold text-ui text-ink">The sender drops it at the Wave warehouse</Text>
                    {from?.description ? <Text className="mt-1 font-sans text-body text-muted">{from.description}</Text> : null}
                  </View>
                ) : (
                <>
                <View className="flex-row" style={{ gap: 12 }}>
                  <View className="flex-1"><Field label="Building or shop" value={building} onChangeText={setBuilding} placeholder="Shell station" maxLength={60} /></View>
                  <View className="flex-1"><Field label="Floor or unit" value={floor} onChangeText={setFloor} placeholder="Ground" maxLength={20} /></View>
                </View>
                <Field label="Landmark" value={landmark} onChangeText={setLandmark} placeholder="Opposite Legon main gate" maxLength={80} />
                <View>
                  <Text className="mb-2 font-sans-bold text-body text-ink">How they hand it over</Text>
                  <View className="flex-row flex-wrap" style={{ gap: 8 }} accessibilityRole="radiogroup">
                    {HANDOVER.map((h) => (
                      <Pressable
                        key={h}
                        onPress={() => setHandover(h)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: handover === h }}
                        className={`min-h-[40px] justify-center rounded-input border-2 px-3.5 ${handover === h ? "border-ink bg-ink" : "border-line bg-surface"}`}
                      >
                        <Text className={`font-sans-bold text-meta ${handover === h ? "text-white" : "text-ink"}`}>{h}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
                </>
                )}
                <Field
                  label="Pickup instructions (optional)"
                  value={instructions}
                  onChangeText={setInstructions}
                  multiline
                  placeholder={atWarehouse ? "Dropping it off on Monday morning." : "Call when you reach the Shell station."}
                  maxLength={140}
                />
                <PickerRow
                  icon={<PinDotIcon size={18} color={colors.ink} strokeWidth={1.9} />}
                  label="You collect at"
                  value={to?.name}
                  placeholder="Choose a pickup point"
                  onPress={() => setPicker("to")}
                />
              </View>
  );
  const overlays = (
    <>
      <Sheet visible={picker === "zone" || picker === "to"} onClose={() => setPicker(null)} title={picker === "zone" ? "Pickup area in Accra" : "Where you collect"}>
        <View style={{ gap: 4 }}>
          {(picker === "zone" ? zonePoints : campusPoints).map((c) => (
            <Option
              key={c.id}
              title={c.name}
              meta={picker === "zone" ? undefined : (c.description ?? undefined)}
              selected={(picker === "zone" ? from?.id : to?.id) === c.id}
              onPress={() => {
                if (picker === "zone") setFromId(c.id);
                else setToId(c.id);
                setPicker(null);
              }}
            />
          ))}
        </View>
      </Sheet>
      <Sheet visible={picker === "day"} onClose={() => setPicker(null)} title={category === "standard" ? "Standard runs" : "Priority days"}>
        <View style={{ gap: 4 }}>
          {days.map((d, i) => (
            <Option key={i} title={formatFullDay(d)} selected={dayIndex === i} onPress={() => { setDayIndex(i); setPicker(null); }} />
          ))}
        </View>
      </Sheet>
      <GuestAccountSheet target={accountPrompt} onClose={() => setAccountPrompt(null)} />
    </>
  );

  // People who sent to this student before, for one-tap "Send again".
  const pastSenders: { name: string; phone?: string | null; fromId?: string | null; label: string }[] = [];
  for (const o of myOrders ?? []) {
    if (!o.senderName || pastSenders.some((x) => x.name === o.senderName)) continue;
    pastSenders.push({
      name: o.senderName,
      phone: o.senderPhone,
      fromId: o.originCheckpointId,
      label: [o.senderName, o.originCheckpoint?.name?.split(" & ")[0]].filter(Boolean).join(" · "),
    });
    if (pastSenders.length === 3) break;
  }

  if (isDesktop) {
    // v7 canvas "Web send": the whole form on one page, the delivery summary
    // and Pay in a right panel that stays in view.
    return (
      <View className="flex-1 flex-row bg-canvas" style={{ marginHorizontal: -28 }}>
        <ScreenBody bottomInset={48}>
          <View style={{ paddingHorizontal: 48, paddingTop: 40, gap: 28, maxWidth: 880 }}>
            <Text accessibilityRole="header" className="font-display text-ink" style={{ fontSize: 48, lineHeight: 54 }}>
              New order
            </Text>
            {kindBlock}
            {kind === "shein" ? (
              <View style={{ gap: 14 }}>
                <Text className="font-sans-bold text-subheading text-ink">Your SHEIN order</Text>
                {sheinBlock}
              </View>
            ) : (
            <View style={{ gap: 14 }}>
              <Text className="font-sans-bold text-subheading text-ink">Who's sending it?</Text>
              <View className="flex-row" style={{ gap: 12 }}>
                <View className="flex-1">
                  <Field label="Sender's name" value={senderName} onChangeText={setSenderName} placeholder="Full name" maxLength={80} />
                </View>
                <View className="flex-1">
                  <PhoneField label="Sender's phone" value={senderPhone} onChangeText={(d) => setSenderPhone(d.slice(0, 9))} />
                </View>
              </View>
              {pastSenders.length > 0 ? (
                <View className="flex-row flex-wrap items-center" style={{ gap: 8 }}>
                  <Text className="font-sans text-body text-muted">Send again</Text>
                  {pastSenders.map((p) => (
                    <Pressable
                      key={p.name}
                      onPress={() => {
                        setSenderName(p.name);
                        if (p.phone) setSenderPhone(normalizeGhanaLocalDigits(p.phone).slice(0, 9));
                        if (p.fromId) setFromId(p.fromId);
                      }}
                      accessibilityRole="button"
                      className="min-h-[36px] justify-center rounded-input border-2 border-line bg-surface px-3"
                    >
                      <Text className="font-sans-bold text-meta text-ink">{p.label}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </View>
            )}
            <View style={{ gap: 14 }}>
              <Text className="font-sans-bold text-subheading text-ink">{kind === "shein" ? "Where you collect" : "Where do we collect?"}</Text>
              {collectBlock}
            </View>
            <View style={{ gap: 14 }}>
              <Text className="font-sans-bold text-subheading text-ink">What is it?</Text>
              {categoryBlock}
              {sizeList}
              <Field label="Description" value={description} onChangeText={setDescription} placeholder={kind === "shein" ? "Two dresses and shoes" : "A blue backpack"} maxLength={200} />
              {dayRow}
            </View>
          </View>
        </ScreenBody>

        <View className="border-l border-hairline" style={{ width: 400, paddingHorizontal: 32, paddingTop: 44, paddingBottom: 28, justifyContent: "space-between" }}>
          <View style={{ gap: 16 }}>
            <Text className="font-sans-bold text-ui text-ink">Your delivery</Text>
            <View className="rounded-card border border-hairline bg-surface p-4">
              <RouteLine
                fromLabel={`Pickup · ${from?.name ?? ""}`}
                from={kind === "shein" ? (sheinRef.trim() ? `SHEIN ${sheinRef.trim()}` : "Your SHEIN order") : senderName.trim() || "Who's sending it?"}
                fromSub={kind === "shein" ? null : senderPhone ? `0${senderPhone}` : null}
                toLabel="You, at"
                to={to?.name ?? "your pickup point"}
                toSub={scheduled ? formatFullDay(scheduled) : null}
              />
            </View>
            <View className="rounded-card bg-wash p-4">
              <Text className="font-sans-bold text-body text-ink">Only you can collect</Text>
              <Text className="font-sans text-meta text-ink-700">Your code comes after you pay.</Text>
            </View>
            {quoteNote}
            {needsQuote ? null : promoBox}
          </View>
          <View style={{ gap: 12 }}>
            {error ? <Text className="font-sans text-body text-danger">{error}</Text> : null}
            <View className="flex-row items-end justify-between">
              <Text className="font-sans text-ui text-muted">{size ? `${sizeName} size` : "Total"}</Text>
              <Text className="font-display text-heading-sm text-ink">{priceText}</Text>
            </View>
            <Button
              label={needsQuote ? "Ask for a price" : isGuest ? `Continue · ${formatGhs(payable)}` : `Pay ${formatGhs(payable)}`}
              onPress={() => void pay()}
              loading={createOrder.isPending}
              disabled={!(senderOk && pickupOk && itemOk)}
            />
            <Text className="font-sans text-meta text-muted">We can't carry cash, alcohol, medication, weapons or anything illegal.</Text>
          </View>
        </View>
        {overlays}
      </View>
    );
  }

  return (
    <Screen narrow>
      <TopBar title={step === 3 ? "Review" : "New order"} onBack={back} />
      <View className="mx-gutter h-1.5 overflow-hidden rounded-pill bg-hairline" accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 4, now: step + 1 }}>
        <View className="h-1.5 rounded-pill bg-lime" style={{ width: `${((step + 1) / 4) * 100}%` }} />
      </View>

      <ScreenBody bottomInset={16}>
        <Gutter className="pt-4" style={{ gap: 16 }}>
          <Rise key={step}>
            <Text accessibilityRole="header" className="font-display text-heading text-ink">
              {titles[step]}
            </Text>
          </Rise>

          {step === 0 ? (
            <Rise key="s0" delay={60}>
              {senderBlock}
            </Rise>
          ) : null}

          {step === 1 ? (
            <Rise key="s1" delay={60}>
              {collectBlock}
            </Rise>
          ) : null}

          {step === 2 ? (
            <Rise key="s2" delay={60}>
              <View style={{ gap: 12 }}>
                {categoryBlock}
                {sizeList}
                <Field label="What is it?" value={description} onChangeText={setDescription} placeholder={kind === "shein" ? "Two dresses and shoes" : "A blue backpack"} maxLength={200} />
                {dayRow}
                {quoteNote}
              </View>
            </Rise>
          ) : null}

          {step === 3 ? (
            <Rise key="s3" delay={60}>
              <View style={{ gap: 12 }}>
                {/* v7 canvas review: the route card (sender to you), the size
                    with Edit, and the code promise on wash. */}
                <Pressable
                  onPress={() => setStep(0)}
                  accessibilityRole="button"
                  accessibilityHint="Change the sender or pickup details"
                  className="rounded-card border border-hairline bg-surface p-4"
                >
                  <RouteLine
                    fromLabel={`Pickup · ${from?.name ?? ""}`}
                    from={kind === "shein" ? `SHEIN ${sheinRef.trim()}` : senderName.trim()}
                    fromSub={pickupNotes.split(" · ")[kind === "shein" ? 1 : 0] || null}
                    toLabel="You, at"
                    to={to?.name ?? "your pickup point"}
                    toSub={scheduled ? formatFullDay(scheduled) : null}
                  />
                </Pressable>
                <View className="flex-row items-center justify-between rounded-card border border-hairline bg-surface p-4">
                  <View className="flex-1">
                    <Text className="font-sans-bold text-body text-ink">
                      {sizeName} size · {category === "standard" ? "Standard" : "Priority"}
                    </Text>
                    <Text className="font-sans text-meta text-muted" numberOfLines={1}>{description.trim()}</Text>
                  </View>
                  <Text accessibilityRole="link" onPress={() => setStep(2)} className="font-sans-bold text-body text-link">Edit</Text>
                </View>
                <View className="flex-row items-center rounded-card bg-wash p-4" style={{ gap: 12 }}>
                  <GiftIcon size={22} color={colors.ink} strokeWidth={1.9} />
                  <View className="flex-1">
                    <Text className="font-sans-bold text-body text-ink">Only you can collect</Text>
                    <Text className="font-sans text-meta text-ink-700">Your 6-digit code comes after you pay.</Text>
                  </View>
                </View>
                {quoteNote}
                {needsQuote ? null : promoBox}
                <Text className="font-sans text-meta text-muted">We can't carry cash, alcohol, medication, weapons or anything illegal.</Text>
              </View>
            </Rise>
          ) : null}
        </Gutter>
      </ScreenBody>

      <ActionBar>
        {error ? <Text className="mb-3 font-sans text-body text-danger">{error}</Text> : null}
        {step === 3 ? (
          <View className="mb-3 flex-row items-baseline justify-between">
            <Text className="font-sans text-ui text-muted">Total</Text>
            <Text className="font-display text-heading-sm text-ink">{priceText}</Text>
          </View>
        ) : null}
        <Button
          label={
            step === 3
              ? needsQuote
                ? "Ask for a price"
                : isGuest
                  ? `Continue · ${formatGhs(payable)}`
                  : `Pay ${formatGhs(payable)}`
              : step === 2 && size && !needsQuote
                ? `Next · ${formatGhsCompact(fee)}`
                : "Next"
          }
          onPress={next}
          loading={createOrder.isPending}
          disabled={!canNext}
        />
      </ActionBar>

      {overlays}
    </Screen>
  );
}

function Option({
  title,
  meta,
  selected,
  onPress,
}: {
  title: string;
  meta?: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      className={`flex-row items-center gap-3 rounded-card px-4 py-3.5 ${
        selected ? "bg-lime-faint" : "bg-canvas"
      }`}
    >
      <View className="flex-1">
        <Text className="font-sans-bold text-body text-ink">{title}</Text>
        {meta ? <Text className="font-sans text-body text-muted">{meta}</Text> : null}
      </View>
      {selected ? <CheckIcon size={18} color={colors.ink} strokeWidth={2.2} /> : null}
    </Pressable>
  );
}

/**
 * One line of the route card: a glyph, what the line is for, and the choice.
 *
 * `Row` was close but wrong here — it is a list item with its own card
 * background, and three of them inside a card read as three cards. This is a
 * line inside one card, which is what makes the two ends of the route look
 * like a route.
 */
function PickerRow({
  icon,
  label,
  value,
  placeholder,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  value?: string;
  placeholder: string;
  onPress?: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={`${label}. ${value ?? placeholder}`}
      className="flex-row items-center gap-3 rounded-input py-1.5 active:bg-hairline"
    >
      <View className="h-8 w-8 items-center justify-center rounded-pill bg-lime-faint">{icon}</View>
      <View className="min-w-0 flex-1">
        <Text className="font-sans text-meta text-muted">{label}</Text>
        <Text
          className={`font-sans-medium text-body ${value ? "text-ink" : "text-muted"}`}
          numberOfLines={1}
        >
          {value ?? placeholder}
        </Text>
      </View>
      {onPress ? <ChevronRightIcon size={18} color={colors.icon} strokeWidth={2} /> : null}
    </Pressable>
  );
}

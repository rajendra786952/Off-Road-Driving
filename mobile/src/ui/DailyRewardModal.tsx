import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { play } from '../audio/sound';
import { DAILY_REWARDS, claimDailyReward, dailyRewardStatus } from '../state/save';
import { commitSave, getState, useStore } from '../state/store';
import { Bar, Btn, C, Coin, fmt } from './kit';
import { notify } from './notice';

function formatCountdown(now: Date): string {
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  const sec = Math.max(0, Math.floor((next.getTime() - now.getTime()) / 1000));
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export function DailyRewardModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const save = useStore((s) => s.save);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [now, setNow] = useState(() => new Date());
  const [justClaimed, setJustClaimed] = useState<{ day: number; coins: number } | null>(null);
  const anim = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const pop = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) return;
    setNow(new Date());
    setJustClaimed(null);
    anim.setValue(0);
    pop.setValue(0);
    Animated.spring(anim, { toValue: 1, useNativeDriver: true, speed: 18, bounciness: 7 }).start();
    const tick = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(tick);
  }, [visible, anim, pop]);

  const status = dailyRewardStatus(save, now);

  useEffect(() => {
    if (!visible || !status.canClaim) {
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 750, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [visible, status.canClaim, pulse]);

  const onClaim = useCallback(() => {
    const res = claimDailyReward(getState().save);
    if (!res || !commitSave(res.save)) return;
    play('win');
    setJustClaimed({ day: res.day, coins: res.coins });
    pop.setValue(0);
    Animated.spring(pop, { toValue: 1, useNativeDriver: true, speed: 14, bounciness: 12 }).start();
    notify(`Day ${res.day} reward: +${fmt(res.coins)} coins!`, 'reward');
  }, [pop]);

  useEffect(() => {
    if (!visible || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        play('click');
        onClose();
      } else if (e.key === 'Enter' && dailyRewardStatus(getState().save).canClaim) {
        onClaim();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, onClose, onClaim]);

  if (!visible) return null;

  const split = width >= 600;
  const compact = height < 460;
  const maxCardH = Math.max(250, height - insets.top - insets.bottom - 14);
  const progress = status.currentStreak / DAILY_REWARDS.length;
  const countdown = formatCountdown(now);
  const heroDay = status.canClaim ? status.nextDay : Math.max(1, status.currentStreak);
  const heroCoins = status.canClaim ? status.rewardCoins : DAILY_REWARDS[heroDay - 1].coins;

  const heroPanel = (
    <View
      style={[
        st.heroCard,
        compact && { padding: 12, gap: 6 },
        split && { flex: 0.95 },
        status.canClaim ? st.heroReady : st.heroClaimed,
      ]}
    >
      <View style={[st.heroPill, status.canClaim ? st.heroPillReady : st.heroPillDone]}>
        <Text style={[st.heroPillText, status.canClaim ? { color: '#101820' } : { color: C.greenHi }]}>
          {status.canClaim ? `TODAY • DAY ${heroDay}` : `CLAIMED TODAY • DAY ${heroDay}`}
        </Text>
      </View>

      <Animated.View
        style={[
          st.heroCoinHalo,
          compact && { paddingVertical: 4 },
          status.canClaim
            ? { transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.07] }) }] }
            : justClaimed
              ? { transform: [{ scale: pop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.15, 1] }) }] }
              : undefined,
        ]}
      >
        <View style={st.coinRowBig}>
          <Coin size={compact ? 30 : 38} />
          <Text style={[st.heroAmount, compact && { fontSize: 28 }, !status.canClaim && { color: C.greenHi }]}>
            +{fmt(heroCoins)}
          </Text>
        </View>
        <Text style={st.heroCurrency}>COINS</Text>
      </Animated.View>

      <View style={st.streakBox}>
        <View style={st.streakLabelRow}>
          <Text style={st.streakLabel}>7-Day Streak</Text>
          <Text style={st.streakCount}>{status.currentStreak} / {DAILY_REWARDS.length}</Text>
        </View>
        <View style={st.streakBarWrap}>
          <Bar value={progress} color={status.currentStreak >= 7 ? C.gold : C.greenHi} height={compact ? 6 : 8} />
        </View>
      </View>

      <Text style={st.heroHint} numberOfLines={2}>
        {status.canClaim
          ? status.streakReset
            ? 'Missed a day — claim Day 1 to restart your streak!'
            : heroDay === 7
              ? 'Day 7 Jackpot unlocked! Claim your grand reward.'
              : `Come back tomorrow for Day ${heroDay + 1} (+${fmt(DAILY_REWARDS[heroDay].coins)} coins).`
          : `Next reward: Day ${status.nextDay} (+${fmt(status.rewardCoins)}) in ${countdown}`}
      </Text>

      {status.canClaim ? (
        <Btn
          small={compact}
          label="CLAIM REWARD"
          color={C.green}
          onPress={onClaim}
          style={st.heroBtn}
        />
      ) : (
        <Btn
          small={compact}
          label={justClaimed ? 'AWESOME! CLOSE' : `NEXT IN ${countdown}`}
          color={justClaimed ? C.blue : C.grey}
          onPress={onClose}
          style={st.heroBtn}
        />
      )}
    </View>
  );

  const ladderRows = DAILY_REWARDS.map((item) => {
    const claimed = item.day <= status.currentStreak;
    const today = status.canClaim && item.day === status.nextDay;
    const jackpot = item.day === DAILY_REWARDS.length;

    return (
      <View
        key={item.day}
        style={[
          st.stepRow,
          compact && { paddingVertical: 5, paddingHorizontal: 8 },
          jackpot && !claimed && !today && st.stepJackpot,
          claimed && st.stepClaimed,
          today && st.stepToday,
        ]}
      >
        <View
          style={[
            st.stepBadge,
            claimed && st.badgeClaimed,
            today && st.badgeToday,
            !claimed && !today && jackpot && st.badgeJackpot,
          ]}
        >
          <Text
            style={[
              st.stepBadgeText,
              claimed && { color: '#0f2418' },
              today && { color: '#101820' },
              !claimed && !today && jackpot && { color: C.gold },
            ]}
          >
            {claimed ? '✓' : today ? '▶' : jackpot ? '★' : String(item.day)}
          </Text>
        </View>

        <View style={{ flex: 1 }}>
          <Text style={[st.stepTitle, today && { color: C.gold }, claimed && { color: C.greenHi }]} numberOfLines={1}>
            {jackpot ? 'Day 7 Jackpot' : `Day ${item.day}`}
          </Text>
        </View>

        <View style={st.stepRight}>
          <Coin size={13} />
          <Text style={[st.stepCoins, jackpot && { color: '#ffe37a' }, claimed && { color: C.greenHi }]}>
            +{fmt(item.coins)}
          </Text>
          <Text
            style={[
              st.stepStatus,
              claimed && { color: C.greenHi },
              today && { color: C.gold },
              !claimed && !today && jackpot && { color: C.orange },
            ]}
          >
            {claimed ? 'CLAIMED' : today ? 'TODAY' : 'LOCKED'}
          </Text>
        </View>
      </View>
    );
  });

  const ladderMaxH = Math.max(180, maxCardH - (compact ? 68 : 88));
  const ladderPanel = (
    <View style={[st.ladderCard, split && { flex: 1.05, maxHeight: ladderMaxH }]}>
      <Text style={st.ladderHead}>7-DAY REWARD LADDER</Text>
      {split ? (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={st.ladderList}>
          {ladderRows}
        </ScrollView>
      ) : (
        <View style={st.ladderList}>{ladderRows}</View>
      )}
    </View>
  );

  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        st.scrim,
        {
          opacity: anim,
          paddingTop: insets.top + 8,
          paddingBottom: insets.bottom + 8,
          paddingLeft: insets.left + 10,
          paddingRight: insets.right + 10,
        },
      ]}
    >
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close daily rewards" />
      <Animated.View
        style={[
          st.modal,
          { maxHeight: maxCardH, maxWidth: split ? 790 : 480, padding: compact ? 12 : 16 },
          { transform: [{ scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }] },
        ]}
      >
        <View style={[st.header, compact && { marginBottom: 8 }]}>
          <View style={{ flex: 1 }}>
            <Text style={[st.title, compact && { fontSize: 18 }]}>DAILY REWARDS</Text>
            <Text style={st.sub} numberOfLines={1}>
              Check in every day for bigger payouts up to +5,000 coins
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={10}
            onPress={() => {
              play('click');
              onClose();
            }}
            style={({ pressed }) => [st.close, pressed && { opacity: 0.75, transform: [{ scale: 0.92 }] }]}
          >
            <Text style={st.closeText}>✕</Text>
          </Pressable>
        </View>

        {split ? (
          <View style={st.splitBody}>
            {heroPanel}
            {ladderPanel}
          </View>
        ) : (
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={st.stackBody}>
            {heroPanel}
            {ladderPanel}
          </ScrollView>
        )}
      </Animated.View>
    </Animated.View>
  );
}

const st = StyleSheet.create({
  scrim: {
    backgroundColor: 'rgba(5,10,14,0.8)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 30,
  },
  modal: {
    width: '100%',
    backgroundColor: C.panel,
    borderRadius: 22,
    borderWidth: 2,
    borderColor: '#365063',
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 14,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  title: { color: C.gold, fontSize: 21, fontWeight: '900', letterSpacing: 1.1 },
  sub: { color: C.dim, fontSize: 12, fontWeight: '700', marginTop: 2 },
  close: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: C.panelHi,
    borderWidth: 1,
    borderColor: C.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: { color: C.text, fontSize: 16, fontWeight: '900' },
  splitBody: { flexShrink: 1, minHeight: 0, flexDirection: 'row', gap: 12, alignItems: 'stretch' },
  stackBody: { gap: 12 },
  heroCard: {
    backgroundColor: '#101a22',
    borderRadius: 18,
    borderWidth: 2,
    padding: 16,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  heroReady: {
    borderColor: C.gold,
    backgroundColor: '#221d10',
    shadowColor: C.gold,
    shadowOpacity: 0.28,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 0 },
    elevation: 6,
  },
  heroClaimed: { borderColor: C.green, backgroundColor: '#102218' },
  heroPill: { borderRadius: 99, paddingHorizontal: 12, paddingVertical: 4 },
  heroPillReady: { backgroundColor: C.gold },
  heroPillDone: { backgroundColor: 'rgba(47,158,85,0.25)', borderWidth: 1, borderColor: C.green },
  heroPillText: { fontSize: 11, fontWeight: '900', letterSpacing: 0.9 },
  heroCoinHalo: { alignItems: 'center', paddingVertical: 6 },
  coinRowBig: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  heroAmount: { color: C.gold, fontSize: 34, fontWeight: '900', letterSpacing: 0.5 },
  heroCurrency: { color: C.dim, fontSize: 11, fontWeight: '900', letterSpacing: 2, marginTop: 2 },
  streakBox: { alignSelf: 'stretch', gap: 5 },
  streakLabelRow: { flexDirection: 'row', justifyContent: 'space-between' },
  streakLabel: { color: C.dim, fontSize: 11, fontWeight: '800' },
  streakCount: { color: C.text, fontSize: 11, fontWeight: '900' },
  streakBarWrap: {
    flexDirection: 'row',
    backgroundColor: C.bg,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: C.line,
    padding: 2,
  },
  heroHint: { color: C.dim, fontSize: 12, fontWeight: '700', textAlign: 'center', lineHeight: 16 },
  heroBtn: { alignSelf: 'stretch' },
  ladderCard: {
    backgroundColor: '#101a22',
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: C.line,
    padding: 10,
    minHeight: 0,
  },
  ladderHead: { color: C.dim, fontSize: 10, fontWeight: '900', letterSpacing: 1.2, marginBottom: 6, paddingHorizontal: 2 },
  ladderList: { gap: 5 },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    backgroundColor: C.panel,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: C.line,
    paddingVertical: 7,
    paddingHorizontal: 10,
  },
  stepClaimed: { borderColor: C.green, backgroundColor: '#12261a' },
  stepToday: { borderColor: C.gold, backgroundColor: '#262111' },
  stepJackpot: { borderColor: '#9c5c26', backgroundColor: '#1c1510' },
  stepBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: C.panelHi,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeClaimed: { backgroundColor: C.greenHi },
  badgeToday: { backgroundColor: C.gold },
  badgeJackpot: { backgroundColor: '#3d2412', borderWidth: 1, borderColor: '#b5682a' },
  stepBadgeText: { color: C.dim, fontSize: 11, fontWeight: '900' },
  stepTitle: { color: C.text, fontSize: 13, fontWeight: '800' },
  stepRight: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  stepCoins: { color: C.gold, fontSize: 13, fontWeight: '900', minWidth: 52, textAlign: 'right' },
  stepStatus: { color: C.dim, fontSize: 9, fontWeight: '900', letterSpacing: 0.6, minWidth: 46, textAlign: 'right' },
});

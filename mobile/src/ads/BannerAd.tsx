// Anchored adaptive banner for non-gameplay screens. Mounted once at the app shell
// level so switching between Home, Levels and Garage does not churn banner requests,
// and unmounted completely while driving.
import React, { memo, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { adUnitId } from './AdConfig';
import { gma } from './native';
import { describeAdError, setAdsStatus } from './diagnostics';
import { useBannersAllowed } from './AdMobManager';
import { SimBanner } from './simAd';

const BANNER_RETRY_MS = 60_000;

export const BannerAd = memo(function BannerAd() {
  const allowed = useBannersAllowed();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!failed || !allowed) return;
    const t = setTimeout(() => setFailed(false), BANNER_RETRY_MS);
    return () => clearTimeout(t);
  }, [failed, allowed]);

  const lib = allowed && !failed ? gma() : null;
  // Expo Go / a build without the AdMob native module: a placeholder in development, nothing in release
  if (!lib) {
    return __DEV__ && allowed ? (
      <View style={{ paddingBottom: insets.bottom }}>
        <SimBanner />
      </View>
    ) : null;
  }
  const SdkBanner = lib.BannerAd;
  return (
    <View accessibilityLabel="Advertisement" style={{ alignItems: 'center', paddingBottom: insets.bottom, backgroundColor: '#0e161d' }}>
      <SdkBanner
        unitId={adUnitId('banner')}
        size={lib.BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
        onAdLoaded={() => setAdsStatus({ banner: 'loaded and showing' })}
        onAdFailedToLoad={(e) => {
          setAdsStatus({ banner: `${describeAdError(e)} (will retry)` });
          setFailed(true);
        }}
      />
    </View>
  );
});

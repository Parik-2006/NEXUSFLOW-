/**
 * NexusFlowLogo — the official NEXUSFLOW brand marks (icon + wordmark).
 *
 * Two variants (branding update 2026-12-16), one place for asset references:
 *  - "primary": landing / login only  (source: assets/branding/nexusflow-logo-primary.webp, 2048×2048)
 *  - "app":     every other screen    (source: assets/branding/nexusflow-logo-app.webp, 2048×2048)
 * Rendered assets are 512×512 derivatives (resize only: same artwork, alpha kept).
 *
 * - Square, transparent image → fixed 1:1 box + resizeMode "contain": never
 *   distorted or cropped, no background, no layout shift (size is reserved).
 * - The wordmark is part of the image, so screens should not repeat a
 *   "NexusFlow" text title next to it.
 */
import React from "react";
import { Image, StyleSheet, View, ViewStyle } from "react-native";

export const LOGO_ASSETS = {
  primary: require("../../assets/branding/nexusflow-logo-primary-512.webp"),
  app: require("../../assets/branding/nexusflow-logo-app-512.webp"),
} as const;

export type LogoVariant = keyof typeof LOGO_ASSETS;

type Props = {
  /** Rendered width/height in px (the logo is square). */
  size?: number;
  style?: ViewStyle;
  /** "primary" on the landing / login screen only; "app" everywhere else. */
  variant?: LogoVariant;
  /** Accessible name; the image contains the "NEXUSFLOW" wordmark. */
  accessibilityLabel?: string;
};

export default function NexusFlowLogo({ size = 120, style, variant = "app", accessibilityLabel = "NexusFlow logo" }: Props) {
  return (
    <View style={[{ width: size, height: size }, style]}>
      <Image
        source={LOGO_ASSETS[variant]}
        style={styles.image}
        resizeMode="contain"
        accessible
        accessibilityRole="image"
        accessibilityLabel={accessibilityLabel}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  image: { width: "100%", height: "100%", backgroundColor: "transparent" },
});

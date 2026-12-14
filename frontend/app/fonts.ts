import { Instrument_Sans, Instrument_Serif, JetBrains_Mono } from "next/font/google";

export const serif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-cat-serif",
  display: "swap",
  // The automatic fallback sizes both styles from upright Times, so the desktop headline
  // takes an extra line until the font lands. globals.css sizes each style on its own.
  // Plain Times is last for Firefox, which skips other @font-face rules while one loads.
  adjustFontFallback: false,
  fallback: ["Cat Serif Fallback", "Cat Serif Fallback Noto", "Times New Roman"],
});

export const sans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-cat-sans",
  display: "swap",
});

export const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-cat-mono",
  display: "swap",
  // The automatic fallback stretches Arial, whose capitals run so wide that the phone nav
  // wraps and the page jumps when the font lands. Courier New has the same 0.6em advance.
  adjustFontFallback: false,
  fallback: ["Courier New"],
});

export const fontVars = `${serif.variable} ${sans.variable} ${mono.variable}`;

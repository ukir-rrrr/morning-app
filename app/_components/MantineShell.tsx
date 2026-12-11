"use client";

import "@mantine/core/styles/default-css-variables.css";
import "@mantine/core/styles/global.css";
import "@mantine/core/styles/Group.css";
import "@mantine/core/styles/Stack.css";
import "@mantine/core/styles/SimpleGrid.css";
import "@mantine/core/styles/Badge.css";
import "@mantine/core/styles/SegmentedControl.css";
import "@mantine/core/styles/FloatingIndicator.css";
import "@mantine/core/styles/Tooltip.css";
import "@mantine/core/styles/Popover.css";
import "@mantine/core/styles/UnstyledButton.css";
import "@mantine/core/styles/Text.css";

import { createTheme, MantineProvider, type MantineColorsTuple } from "@mantine/core";
import type { ReactNode } from "react";

// アプリ既存の藍色（#2d3f63）を中心にした10段階。
const ink: MantineColorsTuple = [
  "#eef2f8",
  "#dce3ef",
  "#bdd2e4",
  "#9cb5d0",
  "#7899b8",
  "#5b7ca2",
  "#45628a",
  "#2d3f63",
  "#233150",
  "#18223a",
];

// 文字盤の起床マークと同じ黄土色。
const ochre: MantineColorsTuple = [
  "#fbf5ea",
  "#f2e5cc",
  "#e5cc9f",
  "#d8b273",
  "#cc9d55",
  "#c39045",
  "#b7853f",
  "#a07233",
  "#8a6129",
  "#6f4d1f",
];

const theme = createTheme({
  respectReducedMotion: true,
  primaryColor: "ink",
  primaryShade: 7,
  colors: { ink, ochre },
  fontFamily: "var(--font-sans)",
  fontFamilyMonospace: "ui-monospace, monospace",
  headings: { fontFamily: "var(--font-mincho)", fontWeight: "600" },
  defaultRadius: "xs",
  black: "#1b1b1b",
  components: {
    Tooltip: {
      defaultProps: { withArrow: true, color: "#1b1b1b", fz: "xs", radius: "xs", openDelay: 60 },
    },
  },
});

export default function MantineShell({ children }: { children: ReactNode }) {
  return (
    <MantineProvider theme={theme} forceColorScheme="light" cssVariablesSelector=":root">
      {children}
    </MantineProvider>
  );
}

"use client";

import "@mantine/core/styles/default-css-variables.css";
import "@mantine/core/styles/global.css";
import "@mantine/core/styles/Paper.css";
import "@mantine/core/styles/Group.css";
import "@mantine/core/styles/Stack.css";
import "@mantine/core/styles/SimpleGrid.css";
import "@mantine/core/styles/Title.css";
import "@mantine/core/styles/Badge.css";
import "@mantine/core/styles/ColorSwatch.css";
import "@mantine/core/styles/Progress.css";
import "@mantine/core/styles/RingProgress.css";
import "@mantine/core/styles/SegmentedControl.css";
import "@mantine/core/styles/FloatingIndicator.css";
import "@mantine/core/styles/Tooltip.css";
import "@mantine/core/styles/Popover.css";
import "@mantine/core/styles/UnstyledButton.css";
import "@mantine/core/styles/Alert.css";
import "@mantine/core/styles/Divider.css";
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

const clay: MantineColorsTuple = [
  "#fbf3ec",
  "#f3e3d4",
  "#e7c6a8",
  "#dba67a",
  "#d08b55",
  "#c49a6c",
  "#b9733f",
  "#a35f30",
  "#8a4f27",
  "#6f3f1f",
];

const theme = createTheme({
  primaryColor: "ink",
  primaryShade: 7,
  colors: { ink, clay },
  fontFamily: "var(--font-sans)",
  fontFamilyMonospace: "ui-monospace, monospace",
  headings: { fontFamily: "var(--font-mincho)", fontWeight: "600" },
  defaultRadius: "lg",
  black: "#1b1b1b",
  components: {
    Paper: { defaultProps: { withBorder: true } },
    Tooltip: { defaultProps: { withArrow: true, color: "ink.8", fz: "xs" } },
  },
});

export default function MantineShell({ children }: { children: ReactNode }) {
  return (
    <MantineProvider theme={theme} forceColorScheme="light" cssVariablesSelector=":root">
      {children}
    </MantineProvider>
  );
}

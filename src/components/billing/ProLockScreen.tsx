"use client";

// Non-Pro upsell for Radar and Tracker. The layout lives in PaywallScreen now (one paywall design for the product,
// owner 15 Dec); this keeps the tracker and radar entry points, and their copy, exactly as they were.
import React from "react";
import PaywallScreen from "./PaywallScreen";

type Kind = "radar" | "tracker";

export default function ProLockScreen({ kind }: { kind: Kind }) {
  const radar = kind === "radar";
  return (
    <PaywallScreen
      title={radar ? "Unlock the 3D job radar" : "Unlock application tracker"}
      subtitle={
        radar
          ? "The interactive 3D globe radar is for Career Monke Pro members."
          : "Upgrade to Career Monke Pro to save jobs, track interview stages and manage your pipeline."
      }
      backdrop={radar ? "radar" : "board"}
      testId="pro-lock-screen"
      idPrefix="cmLock"
    />
  );
}

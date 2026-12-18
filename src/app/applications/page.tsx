"use client";

import React from "react";

import TrackerPageInner from "@/components/tracker/TrackerPageInner";

export default function ApplicationsPage() {
  // The tracker pays a Free reader through /pricing, and the way back is the page they asked for, not the tracker.
  return <TrackerPageInner returnPath="/applications" />;
}

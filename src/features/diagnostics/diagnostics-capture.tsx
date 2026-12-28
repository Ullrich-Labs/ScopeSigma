"use client";
import { useEffect } from "react";
import { installCapture } from "./capture";
export function DiagnosticsCapture() { useEffect(() => installCapture(), []); return null; }

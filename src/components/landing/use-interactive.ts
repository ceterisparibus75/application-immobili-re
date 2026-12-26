"use client";
import { useSyncExternalStore } from "react";

// Le HTML initial reste lisible. Les commandes attendent leurs gestionnaires de clic.
const subscribe = () => () => {};
const client = () => true;
const server = () => false;

export function useInteractive() {
  return useSyncExternalStore(subscribe, client, server);
}

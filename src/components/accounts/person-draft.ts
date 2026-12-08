import { useState, type ReactNode } from "react";

export type PersonFormHeader = (busy: boolean) => ReactNode;

/** Shared contact draft survives changing account type before submission. */
export function usePersonDraft(initial?: { name?: string; firstName?: string; lastName?: string; email?: string; phone?: string }) {
  const [name, setName] = useState(initial?.name ?? [initial?.firstName, initial?.lastName].filter(Boolean).join(" "));
  const [email, setEmail] = useState(initial?.email ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const match = /^(\S*)(?:\s(.*))?$/.exec(name);
  const firstName = match?.[1] ?? "";
  const lastName = match?.[2] ?? "";
  const setFirstName = (first: string) => setName([first, lastName].filter(Boolean).join(" "));
  const setLastName = (last: string) => setName(last ? firstName + " " + last : firstName);
  return { name, setName, email, setEmail, phone, setPhone, firstName, lastName, setFirstName, setLastName };
}
export type PersonDraft = ReturnType<typeof usePersonDraft>;

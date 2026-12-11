import { useState, type ReactNode } from "react";

export type PersonFormHeader = (busy: boolean) => ReactNode;

/** Contact fields survive switching offers; role-specific options do not. */
export function usePersonDraft() {
  const [names, setNames] = useState({ name: "", firstName: "", lastName: "" });
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const setName = (name: string) => {
    const match = /^(\S+)(?:\s+(.*))?$/.exec(name.trim());
    setNames({ name, firstName: match?.[1] ?? "", lastName: match?.[2] ?? "" });
  };
  const setFirstName = (firstName: string) => setNames(previous => ({
    ...previous, firstName, name: [firstName, previous.lastName].filter(Boolean).join(" "),
  }));
  const setLastName = (lastName: string) => setNames(previous => ({
    ...previous, lastName, name: [previous.firstName, lastName].filter(Boolean).join(" "),
  }));
  return { ...names, setName, email, setEmail, phone, setPhone, setFirstName, setLastName };
}
export type PersonDraft = ReturnType<typeof usePersonDraft>;

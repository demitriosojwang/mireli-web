"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";

/**
 * Second-approver picker. Lists the other listed administrators who can
 * countersign (never the caller), so mutual approval between the two founders
 * is one click instead of typing an email from memory. Falls back to a free
 * input only when the server returns no list.
 */
export function ApproverSelect({
  value,
  onChange,
  approvers,
  disabled,
  label = "Second approver",
  hint,
}: {
  value: string;
  onChange: (email: string) => void;
  approvers: string[];
  disabled?: boolean;
  label?: string;
  hint?: string;
}) {
  const id = useId();
  const hasList = approvers.length > 0;

  if (!hasList) {
    return (
      <div className="space-y-1">
        <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</Label>
        <input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="second.approver@mireli.test"
          className="w-full rounded-lg border px-2.5 py-1.5 text-sm text-foreground"
        />
        {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</Label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-lg border bg-card px-2.5 py-1.5 text-sm text-foreground disabled:opacity-60"
      >
        <option value="">Choose who countersigns…</option>
        {approvers.map((email) => (
          <option key={email} value={email}>{email}</option>
        ))}
      </select>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

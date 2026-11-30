"use client";

import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { parsePastedRoomCode } from "@/features/tournaments/model";

interface RoomCodeInputProps extends Omit<ComponentPropsWithoutRef<"input">, "onChange"> {
  value: string;
  onValueChange: (code: string) => void;
  onPasteError: () => void;
}

export const RoomCodeInput = forwardRef<HTMLInputElement, RoomCodeInputProps>(function RoomCodeInput(
  { onValueChange, onPasteError, ...props }, ref,
) {
  return <input {...props} ref={ref} type="text" inputMode="text" maxLength={6}
    autoComplete="off" autoCapitalize="none" enterKeyHint="go" spellCheck={false}
    onChange={event => onValueChange(event.target.value)}
    onPaste={event => {
      const text = event.clipboardData.getData("text/plain");
      // Short edits should still replace the current selection using the native input.
      if (/^[a-z0-9]{1,5}$/i.test(text)) return;
      event.preventDefault();
      const code = parsePastedRoomCode(text);
      if (code === null) onPasteError();
      else onValueChange(code);
    }} />;
});

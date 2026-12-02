export function chatShortcutBlocked(event: KeyboardEvent) {
  const active = document.activeElement;
  return event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey
    || Boolean(active?.closest('input, textarea, select, [role="textbox"], [role="combobox"], [role="slider"], [role="spinbutton"], [role="radio"]')
      || (active instanceof HTMLElement && active.isContentEditable)
      || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]'));
}

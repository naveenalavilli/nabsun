// Some IMEs report the composition-processing key code on the key that
// confirms a candidate even when isComposing is already false.
export function isImeKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** A <dialog> over the page: Tab stays in it, the page behind is out of reach, Escape and a click beside it close it,
    and the focus goes back to the button that opened it. */
export function modal(el: HTMLDialogElement, onClose: () => void) {
  const opener = document.activeElement as HTMLElement | null;
  const beside = (e: MouseEvent) => {
    const box = el.getBoundingClientRect();
    const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    if (e.target === el && !inside) onClose();
  };
  const close = () => onClose();
  el.addEventListener('click', beside);
  el.addEventListener('close', close);
  el.showModal();
  el.focus(); // the dialog itself, so that a screen reader starts with its name
  return {
    destroy() {
      el.removeEventListener('close', close);
      el.close();
      opener?.focus({ preventScroll: true });
      // opened from a menu that has closed since: its button takes the focus
      if (document.activeElement !== opener) opener?.closest('details')?.querySelector('summary')?.focus({ preventScroll: true });
    }
  };
}

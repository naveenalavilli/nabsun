function startAssistantTip() {
  const tip = document.querySelector<HTMLElement>('.assistant-tip');
  const toggle = tip?.querySelector<HTMLButtonElement>('.assistant-tip-toggle');
  const examples = tip?.querySelectorAll<HTMLSpanElement>('.assistant-tip-examples span');
  if (!tip || !toggle || !examples?.length) return;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let index = 0;
  let paused = reducedMotion.matches;
  let timer: number | undefined;
  let letters = Array.from(examples[index].textContent ?? '');
  let typedCount = paused ? letters.length : 0;
  const typed = document.createElement('span');
  typed.className = 'typed-example';
  typed.setAttribute('aria-hidden', 'true');
  examples[index].parentElement?.append(typed);
  examples[index].classList.add('typing-source');

  const animate = () => {
    window.clearTimeout(timer);
    typed.textContent = letters.slice(0, typedCount).join('');
    if (paused || document.hidden) return;
    const finished = typedCount === letters.length;
    timer = window.setTimeout(() => {
      if (finished) {
        examples[index].classList.remove('current', 'typing-source');
        index = (index + 1) % examples.length;
        examples[index].classList.add('current', 'typing-source');
        letters = Array.from(examples[index].textContent ?? '');
        typedCount = 0;
      } else {
        typedCount += 1;
      }
      animate();
    }, finished ? 2500 : 40);
  };

  const syncPlayback = () => {
    toggle.setAttribute('aria-label', paused ? 'Play examples' : 'Pause examples');
    animate();
  };
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    paused = !paused;
    syncPlayback();
  });
  document.addEventListener('visibilitychange', animate);
  reducedMotion.addEventListener('change', () => {
    paused = reducedMotion.matches;
    if (paused) typedCount = letters.length;
    syncPlayback();
  });
  syncPlayback();
}

startAssistantTip();

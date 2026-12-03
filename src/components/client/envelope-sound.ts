const notes: Record<string, number[]> = {
  lacre: [920, 370, 180], "Lilás": [523, 659], Bronze: [196, 294],
  Prata: [784, 1175, 1568], Dourada: [392, 494, 587, 784, 988],
};
export function playEnvelopeSound(context: AudioContext, effect: string) {
  (notes[effect] ?? notes["Lilás"]).forEach((hz, i) => {
    const osc = context.createOscillator(), gain = context.createGain();
    const start = context.currentTime + i * (effect === "lacre" ? .035 : .08);
    osc.type = effect === "Bronze" || effect === "lacre" ? "triangle" : "sine";
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(.001, start);
    gain.gain.exponentialRampToValueAtTime(.05, start + .012);
    gain.gain.exponentialRampToValueAtTime(.001, start + .28);
    osc.connect(gain); gain.connect(context.destination);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    osc.start(start); osc.stop(start + .29);
  });
}

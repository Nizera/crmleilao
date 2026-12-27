const notes: Record<string, number[]> = {
  lacre: [920, 370, 180], "Lilás": [523, 659], Bronze: [196, 294],
  Prata: [784, 1175, 1568], Dourada: [392, 494, 587, 784, 988],
};
const clips=new Map<string,Promise<ArrayBuffer>>();
function loadClip(name:string){
  const cached=clips.get(name);
  if(cached)return cached;
  const request=fetch("/envelopes/"+name+".mp3").then(response=>{
    if(!response.ok)throw new Error("Áudio indisponível");
    return response.arrayBuffer();
  }).catch(error=>{clips.delete(name);throw error;});
  clips.set(name,request);
  return request;
}
export function prepareEnvelopeSound(){
  void loadClip("romper-lacre").catch(()=>{});
}
async function playClip(context:AudioContext,name:string){
  const bytes=await loadClip(name);
  if(context.state==="closed")return;
  const buffer=await context.decodeAudioData(bytes.slice(0));
  if(String(context.state)!=="running")return;
  const source=context.createBufferSource();
  source.buffer=buffer;
  source.connect(context.destination);
  source.onended=()=>source.disconnect();
  source.start();
}
export function playEnvelopeSound(context: AudioContext, effect: string) {
  if(effect==="lacre"||effect==="medalha"){
    void playClip(context,effect==="lacre"?"romper-lacre":"medalha").catch(()=>{});
    return;
  }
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

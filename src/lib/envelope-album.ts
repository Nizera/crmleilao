export const colors = ["Lilás", "Bronze", "Prata", "Dourada"] as const;
export type Edition = {id:string; name:string; image:string; players:readonly string[]; chances:readonly number[]};
export type Discovery = {edition:string; player:string; rarity:string};
const key = (text:string) => text.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();
export type Opening = Discovery & {id:string; openedAt:string};
export type DiscoveryStatus = "new" | "duplicate";

// A batch can share one database timestamp. Break ties in reveal order.
export function openingStatuses(history:Opening[], ids:string[]) {
  const positions=new Map(ids.map((id,index)=>[id,index]));
  const seen=new Set<string>();
  const result=new Map<string,DiscoveryStatus>();
  const ordered=[...history].sort((a,b)=>a.openedAt.localeCompare(b.openedAt)
    || (positions.get(a.id)??-1)-(positions.get(b.id)??-1));
  for(const item of ordered){
    const variant=JSON.stringify([item.edition,key(item.player),key(item.rarity)]);
    if(positions.has(item.id))result.set(item.id,seen.has(variant)?"duplicate":"new");
    seen.add(variant);
  }
  return result;
}

export function buildAlbum(edition:Edition, history:Discovery[]) {
  const counts = new Map<string,number>();
  for (const item of history) {
    if (item.edition !== edition.id) continue;
    const id = key(item.player)+"|"+key(item.rarity);
    counts.set(id,(counts.get(id) ?? 0)+1);
  }
  const cards = edition.players.flatMap(player => colors.flatMap((rarity,index) => {
    if (!(edition.chances[index]>0)) return [];
    const id = key(player)+"|"+key(rarity);
    return [{id,player,rarity,count:counts.get(id) ?? 0}];
  })).map((card,i)=>({...card,number:i+1}));
  const owned = cards.filter(card=>card.count>0).length;
  return {id:edition.id,name:edition.name,image:edition.image,cards,owned,
    extras:cards.reduce((sum,card)=>sum+Math.max(0,card.count-1),0),
    complete:cards.length>0 && owned===cards.length};
}
export type Album = ReturnType<typeof buildAlbum>;

export type AlbumProgress = {owned:number; total:number};
export function albumProgress(edition:Edition, history:Discovery[]):AlbumProgress {
  const album=buildAlbum(edition,history);
  return {owned:album.owned,total:album.cards.length};
}
export type PackResult = {
  player:string; rarity:string; edition?:string|null; discovery?:DiscoveryStatus;
  progress?:AlbumProgress; unitId?:string; gift?:boolean;
};

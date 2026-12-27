import "server-only";
import {clubAccount} from "./club-server";
import type {SocialRow} from "@/components/client/club-social";

export async function socialDirectory(){
  const {db,id}=await clubAccount();
  const {data,error}=await db.rpc("club_directory",{p_customer:id});
  if(error)return null;
  const rows:SocialRow[]=data??[];
  const tokens=rows.filter(r=>r.card).map(r=>r.token);
  for(let i=0;i<tokens.length;i+=80){
    const {data:profiles}=await db.from("club_profiles")
      .select("handle,nickname:appearance->>nickname,identity:appearance->>shareIdentity,album_medal")
      .in("handle",tokens.slice(i,i+80)).eq("visible",true);
    for(const p of profiles??[]){
      const row=rows.find(r=>r.token===p.handle);
      if(!row?.card)continue;
      if(p.identity==="true")row.nickname=p.nickname;
      row.medal=p.album_medal;
    }
    const {data:permissions}=await db.from("club_profiles").select("handle,receive_invites")
      .in("handle",tokens.slice(i,i+80)).eq("visible",true);
    for(const p of permissions??[]){
      const row=rows.find(r=>r.token===p.handle);
      if(row?.card)row.invites=p.receive_invites;
    }
  }
  return rows;
}

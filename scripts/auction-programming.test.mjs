import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const migration='supabase/migrations/20261204210905_auction_programming.sql';
test('programação mantém revisão, fila única, autorização e confirmação idempotente',async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create function is_admin() returns boolean language sql as $$select false$$;
 create table lots(id uuid primary key default gen_random_uuid());`);
 await db.exec(await readFile(migration,'utf8'));
 const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const lid='33333333-3333-4333-8333-333333333333';
 const header={title:'Teste',startsAt:'2099-12-04T20:00:00Z',instance:'test',groupJid:'123@g.us',source:'crm'};
 const lots=[{id:lid,title:'Lote 01',startCents:500,incrementCents:500,buyNowCents:2000,imagePath:null}];
 const save=async(pid,rev,publish,values=lots)=>(await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',[pid,rev,JSON.stringify(header),JSON.stringify(values),publish,'admin'])).rows[0].result;
 assert.equal((await save(id,0,false)).revision,1);
 await assert.rejects(save(id,0,false),/Outro administrador/);
 await assert.rejects(save(id,1,true),/foto/);
 await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[`programming/${id}/photo.jpg`,id]);
 const withPhoto=[{...lots[0],imagePath:`programming/${id}/photo.jpg`}];
 await save(id,1,true,withPhoto);
 assert.equal((await db.query('select count(*)::int n from auction_program_commands')).rows[0].n,1);
 await assert.rejects(save(id,2,true,withPhoto),/enviada/);
 await save(other,0,false,[]);
 await assert.rejects(save(other,1,true,[{...lots[0],id:'44444444-4444-4444-8444-444444444444',imagePath:`programming/${id}/photo.jpg`}]),/Foto não vinculada/);
 await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[`programming/${other}/photo.jpg`,other]);
 await assert.rejects(save(other,1,true,[{...lots[0],id:'44444444-4444-4444-8444-444444444444',imagePath:`programming/${other}/photo.jpg`}]),/duplicate key/);
 await db.query('select cancel_auction_program($1,1,$2)',[other,'admin']);
 assert.equal((await db.query('select status from auction_programs where id=$1',[other])).rows[0].status,'cancelled');
 const command=(await db.query('select id from auction_program_commands')).rows[0].id;
 await db.query('select ack_auction_program($1,$2)',[command,'worker']);
 await db.query('select ack_auction_program($1,$2)',[command,'worker']);
 assert.equal((await db.query('select count(*)::int n from auction_program_audit where action=\'command_ack\'')).rows[0].n,1);
 await db.query('select record_auction_program_execution($1,$2,$3::jsonb)',[id,id+'-1',JSON.stringify({status:'closed',closedAt:'2099-12-04T20:01:00Z',closeReason:'buy_now',winner:null,syncState:'synced'})]);
 assert.equal((await db.query('select status from auction_programs where id=$1',[id])).rows[0].status,'completed');
 const permissions=(await db.query(`select has_function_privilege('authenticated','save_auction_program(uuid,integer,jsonb,jsonb,boolean,text)','execute') client,
 has_function_privilege('service_role','save_auction_program(uuid,integer,jsonb,jsonb,boolean,text)','execute') service,
 has_table_privilege('anon','auction_program_commands','select') anon`)).rows[0];
 assert.deepEqual(permissions,{client:false,service:true,anon:false});
 }finally{await db.close();}
});

test('limpeza exige lote encerrado e sincronizado; imediato e valores fracionados são validados',async()=>{
 const require=createRequire(import.meta.url);
 const source=(await readFile('src/lib/auction-programming.ts','utf8')).replace('"zod"',JSON.stringify(pathToFileURL(require.resolve('zod')).href));
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText;
 const {pollOptionCents,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT,programImagesReady,programLotSchema,programSchema,programValidationMessage,canToggleProgramPause,programShowsOnDashboard,nextPauseAction}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const sold={execution_status:'closed',sync_status:'registered',leader_cents:2000,crm_lot_id:'lot'};
 assert.equal(programImagesReady([sold]),true);
 assert.equal(programImagesReady([{...sold,crm_lot_id:null}]),false);
 assert.equal(programImagesReady([{...sold,sync_status:'review'}]),false);
 assert.equal(programImagesReady([{...sold,execution_status:'open'}]),false);
 assert.equal(programImagesReady([{execution_status:'closed',sync_status:'synced',leader_cents:null,crm_lot_id:null}]),true);
 const lot={id:'11111111-1111-4111-8111-111111111111',title:'Teste',startCents:500,incrementCents:500,buyNowCents:2000};
 assert.equal(programLotSchema.safeParse(lot).success,true);
 assert.equal(programLotSchema.safeParse({...lot,buyNowCents:2300}).success,false);
 assert.equal(programLotSchema.safeParse({...lot,startCents:550}).success,false);
 const empty=programSchema.safeParse({id:lot.id,revision:0,title:'Leilão',startsAt:'2099-12-04T20:00:00Z',lots:[{...lot,title:''}],publish:false});
 assert.equal(empty.success,false);assert.equal(programValidationMessage(empty.error.issues),'Lote 01: informe o título (até 160 caracteres).');
 assert.equal(programSchema.safeParse({id:lot.id,revision:0,title:'Leilão',startsAt:'2099-12-04T20:00:00Z',lots:[],publish:false}).success,true);
 const base={id:lot.id,revision:0,title:'Leilão',startsAt:'2099-12-04T20:00:00Z',publish:false};
 const legacy=programSchema.parse({...base,lots:[lot]});
 assert.equal(legacy.modality,'text');assert.equal(legacy.endsAt,null);assert.equal(legacy.lots[0].optionCents,null);
 const pollLot={...lot,optionCents:[500,1000,1500,2000]};
 assert.deepEqual(pollOptionCents(500,500,4),[500,1000,1500,2000]);
 assert.equal(POLL_DEFAULT_INCREMENT_CENTS,1000);assert.equal(POLL_DEFAULT_OPTION_COUNT,5);
 assert.deepEqual(pollOptionCents(500,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT),[500,1500,2500,3500,4500]);
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-06T20:00:00Z',lots:[pollLot]}).success,true);
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-11T20:00:00Z',lots:[{...pollLot,buyNowCents:null}]}).success,true);
 const noEnds=programSchema.safeParse({...base,modality:'poll',lots:[pollLot]});
 assert.equal(noEnds.success,false);assert.match(programValidationMessage(noEnds.error.issues),/encerramento/);
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-04T19:00:00Z',lots:[pollLot]}).success,false);
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-12T20:00:01Z',lots:[pollLot]}).success,false);
 const badOptions=programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-06T20:00:00Z',lots:[{...pollLot,optionCents:[1000,1500,2000]}]});
 assert.equal(badOptions.success,false);assert.match(programValidationMessage(badOptions.error.issues),/^Lote 01: as opções da enquete/);
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-06T20:00:00Z',lots:[{...pollLot,optionCents:[500,1200,2000]}]}).success,false);
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-06T20:00:00Z',lots:[{...pollLot,buyNowCents:1500}]}).success,false);
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-06T20:00:00Z',lots:[lot]}).success,false);
 assert.equal(programSchema.safeParse({...base,lots:[pollLot]}).success,false);
 assert.equal(programSchema.safeParse({...base,endsAt:'2099-12-06T20:00:00Z',lots:[lot]}).success,false);
 assert.equal(canToggleProgramPause({status:'running'}),true);
 assert.equal(canToggleProgramPause({status:'scheduled'}),true);
 assert.equal(canToggleProgramPause({status:'draft'}),false);
 assert.equal(canToggleProgramPause({status:'completed'}),false);
 assert.equal(programShowsOnDashboard({status:'running',pause_state:'running'}),true);
 assert.equal(programShowsOnDashboard({status:'scheduled',pause_state:'running'}),false);
 assert.equal(programShowsOnDashboard({status:'scheduled',pause_state:'paused'}),true);
 assert.equal(programShowsOnDashboard({status:'running',pause_state:'pausing'}),true);
 assert.equal(programShowsOnDashboard({status:'completed',pause_state:'paused'}),false);
 assert.equal(programShowsOnDashboard({status:'pending',pause_state:'running'}),false);
 assert.equal(nextPauseAction({pause_state:'paused'}),'resume');
 assert.equal(nextPauseAction({pause_state:'pausing'}),'resume');
 assert.equal(nextPauseAction({pause_state:'running'}),'pause');
 assert.equal(nextPauseAction({pause_state:'resuming'}),'pause');
 assert.equal(programSchema.safeParse({...base,modality:'poll',endsAt:'2099-12-06T20:00:00Z',lots:[{...pollLot,buyNowCents:null,optionCents:pollOptionCents(500,500,12).concat(6500)}]}).success,false);
});

test('enquete salva, publica manifesto e cancela; texto antigo e inválidos são preservados/rejeitados',async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create function is_admin() returns boolean language sql as $$select false$$;
 create table lots(id uuid primary key default gen_random_uuid());`);
 await db.exec(await readFile(migration,'utf8'));
 await db.exec(await readFile('supabase/migrations/20261212160000_auction_programming_poll.sql','utf8'));
 const save=async(pid,rev,header,lots,publish=false)=>(await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',[pid,rev,JSON.stringify(header),JSON.stringify(lots),publish,'admin'])).rows[0].result;
 const manifest=async(pid,kind)=>(await db.query('select manifest from auction_program_commands where program_id=$1 and kind=$2',[pid,kind])).rows[0].manifest;
 const head=(group,extra={})=>({title:'Teste',startsAt:'2099-12-04T20:00:00Z',instance:'test',groupJid:group,source:'crm',...extra});
 const lot=(n,extra={})=>({id:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,title:`Lote ${n}`,startCents:500,incrementCents:500,buyNowCents:2000,imagePath:null,...extra});
 // Texto no formato antigo (sem modality/endsAt/optionCents) continua igual, com os campos novos nulos/padrão.
 const textId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 await save(textId,0,head('texto@g.us'),[lot(1)]);
 await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[`programming/${textId}/photo.jpg`,textId]);
 await save(textId,1,head('texto@g.us'),[lot(1,{imagePath:`programming/${textId}/photo.jpg`})],true);
 const textManifest=await manifest(textId,'publish');
 assert.equal(textManifest.modality,'text');assert.equal(textManifest.endsAt,null);
 assert.equal(textManifest.lots[0].optionCents,null);assert.equal(textManifest.lots[0].buyNowCents,2000);
 assert.equal(textManifest.startsAt,'2099-12-04T20:00:00+00:00');
 // Enquete: publica manifesto com modality/endsAt/optionCents e cancela levando a modalidade.
 const pollId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 const pollHead=head('enquete@g.us',{modality:'poll',endsAt:'2099-12-06T20:00:00Z'});
 const pollLots=[lot(2,{optionCents:[500,1000,1500,2000]}),lot(3,{startCents:1000,buyNowCents:null,optionCents:[1000,2000,4000]})];
 await save(pollId,0,pollHead,pollLots);
 const stored=(await db.query('select modality,ends_at from auction_programs where id=$1',[pollId])).rows[0];
 assert.equal(stored.modality,'poll');assert.equal(Date.parse(stored.ends_at),Date.parse('2099-12-06T20:00:00Z'));
 assert.deepEqual((await db.query('select option_cents from auction_program_lots where program_id=$1 order by position',[pollId])).rows.map(r=>r.option_cents),[[500,1000,1500,2000],[1000,2000,4000]]);
 await db.query('insert into auction_program_images(path,program_id)values($1,$2),($3,$2)',[`programming/${pollId}/a.jpg`,pollId,`programming/${pollId}/b.jpg`]);
 const published=await save(pollId,1,pollHead,pollLots.map((l,i)=>({...l,imagePath:`programming/${pollId}/${i?'b':'a'}.jpg`})),true);
 const pollManifest=await manifest(pollId,'publish');
 assert.equal(pollManifest.modality,'poll');assert.equal(Date.parse(pollManifest.endsAt),Date.parse('2099-12-06T20:00:00Z'));
 assert.deepEqual(pollManifest.lots.map(l=>l.optionCents),[[500,1000,1500,2000],[1000,2000,4000]]);
 await db.query('select cancel_auction_program($1,$2,$3)',[pollId,published.revision,'admin']);
 assert.deepEqual(await manifest(pollId,'cancel'),{id:pollId,modality:'poll'});
 // Enquete inválida é rejeitada no banco, sem gravar programa.
 const badId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 await assert.rejects(save(badId,0,head('bad@g.us',{modality:'poll'}),[lot(4,{optionCents:[500,1000]})]),/encerramento/);
 await assert.rejects(save(badId,0,head('bad@g.us',{modality:'poll',endsAt:'2099-12-20T20:00:00Z'}),[lot(4,{optionCents:[500,1000]})]),/encerramento/);
 await assert.rejects(save(badId,0,head('bad@g.us',{modality:'poll',endsAt:'2099-12-06T20:00:00Z'}),[lot(4)]),/opções da enquete/);
 await assert.rejects(save(badId,0,head('bad@g.us',{modality:'poll',endsAt:'2099-12-06T20:00:00Z'}),[lot(4,{optionCents:[1000,1500,2000]})]),/opções da enquete/);
 await assert.rejects(save(badId,0,head('bad@g.us',{modality:'poll',endsAt:'2099-12-06T20:00:00Z'}),[lot(4,{buyNowCents:1500,optionCents:[500,1000,1500,2000]})]),/última opção/);
 await assert.rejects(save(badId,0,head('bad@g.us'),[lot(4,{optionCents:[500,1000]})]),/só se aplicam à enquete/);
 assert.equal((await db.query('select count(*)::int n from auction_programs where id=$1',[badId])).rows[0].n,0);
 }finally{await db.close();}
});
test('foto do lote aceita colar imagem com Ctrl+V no mesmo fluxo de upload',async()=>{
 const form=await readFile('src/components/admin/auction-program-form.tsx','utf8');
 assert.match(form,/onPaste=\{e=>pastePhoto\(l\.id,e\)\}/);
 assert.match(form,/clipboardData\.items/);
 assert.match(form,/void attach\(lotId,list\)/);assert.match(form,/multiple/);assert.match(form,/imagePaths/);
 assert.match(form,/Ctrl/);
});
test('pausar/retomar é idempotente, confirma no ack e erro volta ao estado anterior',async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create function is_admin() returns boolean language sql as $$select false$$;
 create table lots(id uuid primary key default gen_random_uuid());`);
 await db.exec(await readFile(migration,'utf8'));
 await db.exec(await readFile('supabase/migrations/20261212160000_auction_programming_poll.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261212190000_auction_program_pause.sql','utf8'));
 const id='dddddddd-dddd-4ddd-8ddd-dddddddddddd',draft='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
 const header={title:'Teste',startsAt:'2099-12-04T20:00:00Z',instance:'test',groupJid:'pausa@g.us',source:'crm'};
 const lots=[{id:'ffffffff-ffff-4fff-8fff-ffffffffffff',title:'Lote 01',startCents:500,incrementCents:500,buyNowCents:2000,imagePath:`programming/${id}/photo.jpg`}];
 const save=async(pid,rev,publish,values=lots)=>(await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',[pid,rev,JSON.stringify(header),JSON.stringify(values),publish,'admin'])).rows[0].result;
 const setPaused=async(pid,paused)=>(await db.query('select set_auction_program_paused($1,$2,$3) result',[pid,paused,'admin'])).rows[0].result;
 const program=async(pid=id)=>(await db.query('select status,pause_state,error_code,revision from auction_programs where id=$1',[pid])).rows[0];
 const commands=async(kind)=>(await db.query('select id,kind,manifest,status from auction_program_commands where program_id=$1 and kind=$2 order by created_at,revision',[id,kind])).rows;
 const ack=async(kind,error=null)=>{const pending=(await commands(kind)).find(c=>c.status==='pending');assert.ok(pending,`comando ${kind} pendente`);await db.query('select ack_auction_program($1,$2,$3)',[pending.id,'worker',error]);};
 await save(id,0,false,[{...lots[0],imagePath:null}]);
 await assert.rejects(setPaused(id,true),/publicado e ativo/);
 await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[`programming/${id}/photo.jpg`,id]);
 await save(id,1,true);
 assert.equal((await program()).status,'pending');
 // Pausar ainda aguardando o agente (pending) também vale; repetir não duplica.
 assert.equal((await setPaused(id,true)).command,'pause');
 assert.equal((await setPaused(id,true)).command,null);
 assert.equal((await commands('pause')).length,1);
 assert.deepEqual((await commands('pause'))[0].manifest,{id,modality:'text'});
 assert.equal((await program()).pause_state,'pausing');
 // Retomar antes do ack enfileira depois da pausa; ack da pausa não sobrescreve.
 assert.equal((await setPaused(id,false)).command,'resume');
 assert.equal((await setPaused(id,false)).command,null);
 await ack('publish');
 assert.equal((await program()).status,'scheduled');
 await ack('pause');
 assert.equal((await program()).pause_state,'resuming');
 await ack('resume');
 assert.equal((await program()).pause_state,'running');
 // Pausa confirmada no ack; pausar de novo é no-op.
 await setPaused(id,true);await ack('pause');
 assert.equal((await program()).pause_state,'paused');
 assert.equal((await setPaused(id,true)).command,null);
 // Erro do worker ao retomar volta para pausado e permite tentar de novo.
 await setPaused(id,false);await ack('resume','worker_offline');
 assert.equal((await program()).pause_state,'paused');
 assert.equal((await program()).error_code,'worker_offline');
 await setPaused(id,false);await ack('resume');
 assert.equal((await program()).pause_state,'running');
 assert.equal((await program()).error_code,null);
 // Erro ao pausar volta para rodando, sem mandar o programa para revisão.
 await setPaused(id,true);await ack('pause','sem_conexao');
 assert.equal((await program()).pause_state,'running');
 assert.equal((await program()).status,'scheduled');
 // Rascunho e programa encerrado não pausam nem retomam.
 await save(draft,0,false,[]);
 await assert.rejects(setPaused(draft,true),/publicado e ativo/);
 await assert.rejects(setPaused(draft,false),/publicado e ativo/);
 const permissions=(await db.query(`select has_function_privilege('authenticated','set_auction_program_paused(uuid,boolean,text)','execute') client,
 has_function_privilege('service_role','set_auction_program_paused(uuid,boolean,text)','execute') service`)).rows[0];
 assert.deepEqual(permissions,{client:false,service:true});
 }finally{await db.close();}
});
test('botão pausar/retomar aparece na tela ao vivo e no dashboard só com leilão rolando',async()=>{
 const live=await readFile('src/components/admin/auction-program-live.tsx','utf8');
 const control=await readFile('src/components/admin/auction-program-pause-control.tsx','utf8');
 const card=await readFile('src/components/admin/dashboard/auction-live-card.tsx','utf8');
 const dashboard=await readFile('src/app/(admin)/admin/dashboard/page.tsx','utf8');
 assert.match(live,/AuctionProgramPauseControl/);
 assert.match(control,/Pausar leilão/);
 assert.match(control,/Retomar leilão/);
 assert.match(control,/Confirmar pausa/);
 assert.match(control,/setAuctionProgramPaused/);
 assert.match(card,/AuctionProgramPauseControl/);
 assert.match(card,/programShowsOnDashboard/);
 assert.match(card,/if\(!program\)return null/);
 assert.match(dashboard,/AuctionLiveCard/);
 assert.match(dashboard,/loadLiveProgram/);
});
test('aprovar apuração da enquete enfileira comando idempotente e ack confirma ou devolve erro',async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create function is_admin() returns boolean language sql as $$select false$$;
 create table lots(id uuid primary key default gen_random_uuid());`);
 await db.exec(await readFile(migration,'utf8'));
 await db.exec(await readFile('supabase/migrations/20261212160000_auction_programming_poll.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261212190000_auction_program_pause.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261213160000_enquete_aprovacao_crm.sql','utf8'));
 const id='99999999-9999-4999-8999-999999999999';
 const header={title:'Enquete',startsAt:'2099-12-04T20:00:00Z',modality:'poll',endsAt:'2099-12-05T20:00:00Z',instance:'test',groupJid:'aprovacao@g.us',source:'crm'};
 const lots=[{id:'88888888-8888-4888-8888-888888888888',title:'Lote 01',startCents:500,incrementCents:500,buyNowCents:2000,optionCents:[500,1000,1500,2000],imagePath:`programming/${id}/photo.jpg`}];
 const save=async(rev,publish,values=lots)=>(await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',[id,rev,JSON.stringify(header),JSON.stringify(values),publish,'admin'])).rows[0].result;
 const approve=async()=>(await db.query('select request_poll_approval($1,$2) result',[id,'admin'])).rows[0].result;
 await save(0,false,lots.map(l=>({...l,imagePath:null})));
 await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[`programming/${id}/photo.jpg`,id]);
 await save(1,true);
 // Estado de exibição pré-aprovação: líder/pendências na tela, programa em revisão.
 await db.query('select record_auction_program_execution($1,$2,$3::jsonb)',[id,id+'-1',JSON.stringify({status:'review',openedAt:'2099-12-04T20:00:00Z',cutoff:'2099-12-05T20:00:00Z',winner:{cents:1000,participant:'5511999990001@s.whatsapp.net'},pollIssues:0,leaderLabel:'0001',syncState:'synced'})]);
 let row=(await db.query('select p.status,p.approval_state,l.execution_status,l.leader_cents,l.leader_label,l.poll_issues from auction_programs p join auction_program_lots l on l.program_id=p.id where p.id=$1',[id])).rows[0];
 assert.deepEqual(row,{status:'review',approval_state:'none',execution_status:'review',leader_cents:1000,leader_label:'0001',poll_issues:0});
 const first=await approve();assert.equal(first.command,'approve_poll');assert.equal(first.approval_state,'requested');
 const again=await approve();assert.equal(again.command,null);
 assert.equal((await db.query("select count(*)::int n from auction_program_commands where kind='approve_poll'")).rows[0].n,1);
 const command=(await db.query("select id,manifest from auction_program_commands where kind='approve_poll'")).rows[0];
 assert.deepEqual(command.manifest,{id,modality:'poll',actor:'admin'});
 // Erro do worker volta para 'none' com motivo; dá para pedir de novo.
 await db.query('select ack_auction_program($1,$2,$3)',[command.id,'worker','Aguarde o encerramento e resolva todas as pendências.']);
 row=(await db.query('select approval_state,error_code from auction_programs where id=$1',[id])).rows[0];
 assert.equal(row.approval_state,'none');assert.match(row.error_code,/pendências/);
 const retry=await approve();assert.equal(retry.command,'approve_poll');
 const command2=(await db.query("select id from auction_program_commands where kind='approve_poll' and status='pending'")).rows[0].id;
 await db.query('select ack_auction_program($1,$2)',[command2,'worker']);
 row=(await db.query('select approval_state,error_code from auction_programs where id=$1',[id])).rows[0];
 assert.deepEqual(row,{approval_state:'approved',error_code:null});
 assert.equal((await approve()).command,null);
 }finally{await db.close();}
});
test('formulário da enquete tem imediato configurável na última opção',async()=>{
 const form=await readFile('src/components/admin/auction-program-form.tsx','utf8');
 assert.match(form,/Imediato na última opção/);
 assert.match(form,/buyNowCents:e\.target\.checked\?\(l\.optionCents\?\.\at\(-1\)\?\?null\):null/);
 const live=await readFile('src/components/admin/auction-program-live.tsx','utf8');
 assert.match(live,/AuctionPollApproval/);
 const approval=await readFile('src/components/admin/auction-poll-approval.tsx','utf8');
 assert.match(approval,/Aprovar apuração/);
 assert.match(approval,/approveAuctionPoll/);
});
test('padrão da enquete é incremento de R$ 10 com 5 opções',async()=>{
 const form=await readFile('src/components/admin/auction-program-form.tsx','utf8');
 assert.match(form,/incrementCents:modality===\"poll\"\?POLL_DEFAULT_INCREMENT_CENTS/);
 assert.match(form,/pollOptionCents\(500,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT\)/);
 assert.match(form,/incrementCents:POLL_DEFAULT_INCREMENT_CENTS,optionCents:pollOptionCents\(l\.startCents\|\|100,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT\)/);
 assert.doesNotMatch(form,/optionCents\?\.length\?\?6|pollOptionCents\([^)]*,6\)/);
});

test('update_lot altera lote na fila, recusa lote aberto e ack com erro restaura',async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create function is_admin() returns boolean language sql as $$select false$$;
 create table lots(id uuid primary key default gen_random_uuid());`);
 await db.exec(await readFile(migration,'utf8'));
 await db.exec(await readFile('supabase/migrations/20261212160000_auction_programming_poll.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261212190000_auction_program_pause.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261216110000_auction_program_update_lot.sql','utf8'));
 const pid='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
 const lid='00000000-0000-4000-8000-000000000032';
 const header={title:'Teste',startsAt:'2099-12-16T14:30:00Z',endsAt:'2099-12-16T18:30:00Z',modality:'poll',instance:'test',groupJid:'123@g.us',source:'crm'};
 const lots=[{id:lid,title:'MBAPPE PRATA',startCents:7900,incrementCents:1000,buyNowCents:null,imagePath:null,optionCents:[7900,8900,9900,10900,11900]}];
 const save=async(rev,values,publish)=>(await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',[pid,rev,JSON.stringify(header),JSON.stringify(values),publish,'admin'])).rows[0].result;
 await save(0,lots,false);
 await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[`programming/${pid}/a.jpg`,pid]);
 await save(1,[{...lots[0],imagePath:`programming/${pid}/a.jpg`}],true);
 await db.query("update auction_programs set status='running' where id=$1",[pid]);
 const update=async(patch)=>(await db.query('select update_auction_program_lot($1,$2,$3::jsonb,$4) result',[pid,lid,JSON.stringify(patch),'admin'])).rows[0].result;
 const result=await update({startCents:7500,optionCents:[7500,8500,9500,10500,11500]});
 assert.equal(result.command,'update_lot');
 let lot=(await db.query('select start_cents,option_cents from auction_program_lots where id=$1',[lid])).rows[0];
 assert.equal(lot.start_cents,7500);assert.deepEqual(lot.option_cents,[7500,8500,9500,10500,11500]);
 const command=(await db.query("select id,manifest from auction_program_commands where kind='update_lot'")).rows[0];
 assert.equal(command.manifest.previous.startCents,7900);
 assert.equal(command.manifest.lot.startCents,7500);
 // Worker recusa (lote abriu no motor): ack com erro restaura o anterior.
 await db.query('select ack_auction_program($1,$2,$3)',[command.id,'worker','Este lote já abriu e não pode mais ser alterado.']);
 lot=(await db.query('select start_cents,option_cents from auction_program_lots where id=$1',[lid])).rows[0];
 assert.equal(lot.start_cents,7900);assert.deepEqual(lot.option_cents,[7900,8900,9900,10900,11900]);
 // Lote aberto no CRM não altera; opção inválida também não.
 await db.query("update auction_program_lots set execution_status='open' where id=$1",[lid]);
 await assert.rejects(update({startCents:7500,optionCents:[7500,8500]}),/já abriu/);
 await db.query("update auction_program_lots set execution_status='scheduled' where id=$1",[lid]);
 await assert.rejects(update({startCents:7500,optionCents:[7900,8900]}),/opções da enquete/);
 const permissions=(await db.query(`select has_function_privilege('authenticated','update_auction_program_lot(uuid,uuid,jsonb,text)','execute') client,
 has_function_privilege('service_role','update_auction_program_lot(uuid,uuid,jsonb,text)','execute') service`)).rows[0];
 assert.deepEqual(permissions,{client:false,service:true});
 }finally{await db.close();}
});

test('lote com múltiplas fotos salva na ordem e manifesto leva todas',async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create function is_admin() returns boolean language sql as $$select false$$;
 create table lots(id uuid primary key default gen_random_uuid());`);
 await db.exec(await readFile(migration,'utf8'));
 await db.exec(await readFile('supabase/migrations/20261212160000_auction_programming_poll.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261219150000_lote_multiplas_fotos.sql','utf8'));
 const id='99999999-9999-4999-8999-999999999999';
 const header={title:'Teste',startsAt:'2099-12-04T20:00:00Z',instance:'test',groupJid:'fotos@g.us',source:'crm',modality:'poll',endsAt:'2099-12-06T20:00:00Z'};
 const save=async(rev,lots,publish=false)=>(await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',[id,rev,JSON.stringify(header),JSON.stringify(lots),publish,'admin'])).rows[0].result;
 const lot={id:'88888888-8888-4888-8888-888888888888',title:'Lote fotos',startCents:500,incrementCents:500,buyNowCents:null,optionCents:[500,1000],imagePath:null,imagePaths:[]};
 await save(0,[lot]);
 const paths=[`programming/${id}/a.jpg`,`programming/${id}/b.jpg`,`programming/${id}/c.jpg`];
 for(const path of paths)await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[path,id]);
 await save(1,[{...lot,imagePath:paths[0],imagePaths:[paths[1],paths[0],paths[1],paths[2]]}],true);
 const row=(await db.query('select image_path,image_paths from auction_program_lots where program_id=$1',[id])).rows[0];
 assert.equal(row.image_path,paths[1]);assert.deepEqual(row.image_paths,[paths[1],paths[0],paths[2]]);
 const manifest=(await db.query("select manifest from auction_program_commands where program_id=$1 and kind='publish'",[id])).rows[0].manifest;
 assert.deepEqual(manifest.lots[0].imagePaths,[paths[1],paths[0],paths[2]]);
 assert.equal(manifest.lots[0].imagePath,paths[1]);
 }finally{await db.close();}
});

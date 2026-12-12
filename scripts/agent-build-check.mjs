// Build a disposable copy: the running pilot keeps its existing .next intact.
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,realpathSync} from 'node:fs';
import {join,resolve,sep,basename} from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve('.');
const buildRoot=process.argv[2]?resolve(process.argv[2]):join(root,'tmp','agent-build-'+Date.now());
if(!buildRoot.startsWith(join(root,'tmp')+sep)||!/^agent-build-\d+$/.test(basename(buildRoot)))throw Error('Build copy must remain in the task temporary directory.');
mkdirSync(buildRoot,{recursive:true});
if(!realpathSync(buildRoot).startsWith(realpathSync(join(root,'tmp'))+sep))throw Error('Build path resolves outside the task temporary directory.');
const hash=()=>existsSync(join(root,'.next','BUILD_ID'))?createHash('sha256').update(readFileSync(join(root,'.next','BUILD_ID'))).digest('hex'):null;
const before=hash();
for(const path of['src','public','package.json','package-lock.json','tsconfig.json','postcss.config.mjs','next-env.d.ts']){
 if(existsSync(join(root,path)))cpSync(join(root,path),join(buildRoot,path),{recursive:true});
}
const source=readFileSync(join(root,'next.config.ts'),'utf8');
if(!source.includes('export default nextConfig;'))throw Error('Unexpected Next config: inspect before copying.');
writeFileSync(join(buildRoot,'next.config.ts'),source.replace('export default nextConfig;',`nextConfig.turbopack={...nextConfig.turbopack,root:${JSON.stringify(root)}};\nexport default nextConfig;`));
if(!existsSync(join(buildRoot,'node_modules')))symlinkSync(join(root,'node_modules'),join(buildRoot,'node_modules'),'junction');
else if(realpathSync(join(buildRoot,'node_modules'))!==realpathSync(join(root,'node_modules')))throw Error('Unexpected dependency target in build copy.');
const child=spawn(process.execPath,[join(root,'node_modules/next/dist/bin/next'),'build',buildRoot],{cwd:buildRoot,stdio:'inherit',windowsHide:true,
 env:{...process.env,NODE_ENV:'production',NEXT_PUBLIC_SUPABASE_URL:'https://build-only.invalid',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'build-only',NEXT_PUBLIC_SUPABASE_ANON_KEY:'build-only',SUPABASE_SECRET_KEY:'build-only',SUPABASE_SERVICE_ROLE_KEY:'build-only',CRM_AGENT_SERVICE_ENABLED:'no'}});
child.once('error',()=>{process.exitCode=1;});
child.once('exit',code=>{if(before!==hash()){console.error('Running build changed during verification.');process.exitCode=1;return;}console.log('Running pilot BUILD_ID unchanged. Isolated build: '+buildRoot);process.exitCode=code??1;});

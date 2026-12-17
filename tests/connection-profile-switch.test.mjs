import { installChatDisk } from './helpers/chat-disk.mjs';
// Connection profile switches must be scoped to ScenePulse's own request.

const profileEl={
    value:'old-profile',
    dispatchEvent(){},
};

let setCalls=[];
let saveCalls=0;
const ctx={
    chatId:'switch', chat:[{is_user:false,mes:'Welcome'}],
    chatMetadata:{scenepulse:{snapshots:{}}},
    extensionSettings:{scenepulse:{}},
    async saveChat(){saveCalls++},
    saveMetadata(){},
    saveSettingsDebounced(){},
    async setConnectionProfile(value){
        setCalls.push(value);
        profileEl.value=value;
    },
};

const disk = installChatDisk(ctx);
globalThis.SillyTavern={getContext:()=>ctx};
globalThis.localStorage={getItem:()=>null,setItem(){}};
globalThis.toastr={error(){},warning(){},info(){},success(){}};
globalThis.getComputedStyle=()=>({display:'none',visibility:'hidden'});
globalThis.document={
    createElement:()=>({
        style:{},dataset:{},classList:{add(){},remove(){},contains(){return false}},
        appendChild(){},addEventListener(){},querySelector:()=>null,querySelectorAll:()=>[],
    }),
    body:{dataset:{},appendChild(){},addEventListener(){},classList:{add(){},remove(){}}},
    addEventListener(){},
    querySelector(selector){return selector==='#connection_profiles, #connection_profile'?profileEl:null},
    querySelectorAll:()=>[],
    getElementById:()=>null,
};
globalThis.window={addEventListener(){},innerWidth:1280,innerHeight:720};

const {withProfileAndPreset}=await import('../src/generation/engine.js');

let pass=0,fail=0;
function eq(name,actual,expected){
    const a=JSON.stringify(actual),e=JSON.stringify(expected);
    if(a===e){pass++;console.log('  OK   '+name)}
    else{fail++;console.log('  FAIL '+name+' — expected '+e+', got '+a)}
}

console.log('\n── Connection profile scoped switching ──');

let ran=false;
await withProfileAndPreset('', '', async()=>{ran=true});
eq('empty profile leaves SillyTavern profile alone',setCalls,[]);
eq('empty profile still runs callback',ran,true);
eq('empty profile does not force chat save',saveCalls,0);

ran=false;setCalls=[];saveCalls=0;profileEl.value='old-profile';
await withProfileAndPreset('tracker-profile', '', async()=>{
    ran=true;
    eq('callback sees tracker profile',profileEl.value,'tracker-profile');
});
eq('explicit profile runs callback',ran,true);
eq('explicit profile switches and restores through ST API',setCalls,['tracker-profile','old-profile']);
eq('explicit profile restores selector value',profileEl.value,'old-profile');
eq('explicit profile verifies the saved chat before switching',disk.reads,1);
eq('switch and restore never overwrite chat history',saveCalls,0);
ctx.chat.push({is_user:true,mes:'Not saved yet'});
let blocked=false;
try { await withProfileAndPreset('other-profile','',async()=>{}); } catch { blocked=true; }
eq('uncommitted chat blocks profile switch',blocked,true);
eq('no switch when the disk and tab differ',setCalls,['tracker-profile','old-profile']);
eq('no attempt to force save unsaved history',saveCalls,0);
disk.commit();

ran=false;setCalls=[];saveCalls=0;profileEl.value='old-profile';
ctx.setConnectionProfile=async value=>{
    setCalls.push(value);
    profileEl.value=value;
    if(value==='bad-profile')throw new Error('boom');
};
let failed=false;
try{await withProfileAndPreset('bad-profile', '', async()=>{ran=true})}catch{failed=true}
eq('failed profile switch rejects',failed,true);
eq('failed profile switch skips callback',ran,false);
eq('failed profile switch still restores',setCalls,['bad-profile','old-profile']);
eq('failed profile switch restores selector value',profileEl.value,'old-profile');

// Different sources sharing a preset still require an awaited profile switch.
let actualSource='A';
ctx.setConnectionProfile=async value=>{
 await new Promise(resolve=>setTimeout(resolve,5));
 profileEl.value=value;actualSource=value==='tracker-profile'?'B':'A';
};
for(const outcome of ['ok','error','cancel']){
 profileEl.value='old-profile';actualSource='A';
 try{await withProfileAndPreset('tracker-profile','',async()=>{
  eq(outcome+' callback uses loaded provider',actualSource,'B');
  if(outcome==='error')throw new Error('Provider failure');
  if(outcome==='cancel')throw new DOMException('Cancelled','AbortError');
 })}catch{}
 eq(outcome+' restores actual provider',actualSource,'A');
 eq(outcome+' restores profile selector',profileEl.value,'old-profile');
}

console.log(`\n${fail===0?'PASS':'FAIL'} ${pass}/${pass+fail}`);
process.exit(fail?1:0);

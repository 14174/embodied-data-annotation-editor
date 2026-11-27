import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as states from '../static/appliance-state.mjs';
import { splitAt } from '../static/segments.mjs';

function element() {
  return {
    children:[], style:{}, value:'', replaceChildren(...nodes){this.children=nodes;},
    append(...nodes){this.children.push(...nodes);},
    showModal(){this.open=true;}, close(){this.open=false;},
  };
}
const nodes = new Map();
const node = id => { if (!nodes.has(id)) nodes.set(id,element()); return nodes.get(id); };
const drafts = new Map();
const context = vm.createContext({
  ...states, splitAt, URL, URLSearchParams, structuredClone,
  location:{origin:'http://localhost',search:'?episode=0'},
  document:{getElementById:node,createElement:element},
  localStorage:{getItem:k=>drafts.get(k),setItem:(k,v)=>drafts.set(k,v)},
});
const run = code => vm.runInContext(code,context);
const source = fs.readFileSync(new URL('../static/app.mjs',import.meta.url),'utf8')
  .replace(/^import[^\n]+\n/gm,'').replace(/init\(\)\.catch[^\n]*;\s*$/,'');
run(source);
run(`info={dataset_name:'laundry',episode_index:0,frame_count:40,fps:10};
     segments=[{start_frame:0,end_frame:20,caption:'装衣'},
               {start_frame:20,end_frame:40,caption:'关门'}];
     videos=[{currentTime:0.8,readyState:2,pause(){}}]; render=()=>{}; updateButtons=()=>{};`);

run('openApplianceDialog()');
assert.equal(node('appliance-dialog').open,true);
run('videos[0].currentTime=1.4; setApplianceSignal("washer_door","open")');
assert.equal(node('appliance-dialog').open,false);
assert.equal(run('applianceEvents[0].frame_index'),8,'Use the frame captured when opening the picker');
run('videos[0].currentTime=2; openApplianceDialog(); setApplianceSignal("washer_door","closed")');
run('openApplianceDialog(); setApplianceSignal("dryer_cycle","running")');
assert.equal(run('applianceStateAt(applianceEvents,19).washer.door'),'open');
assert.equal(run('applianceStateAt(applianceEvents,20).washer.door'),'closed');
assert.equal(run('applianceStateAt(applianceEvents,20).dryer.cycle'),'running');
assert.equal(run('payload().result.segments[0].appliance_state.washer.door'),'unknown');
assert.equal(run('payload().result.segments[1].appliance_state.washer.door'),'closed');
run('change(splitAt(segments,5))');
assert.equal(run('sourceDraft(selectedSource).applianceEvents[0].frame_index'),8);
run('openApplianceDialog(); setApplianceSignal("washer_door","unknown")');
assert.equal(run('applianceEvents.length'),3,'Edit the state for the same frame and signal');
run('restore(past,future)');
assert.equal(run('applianceStateAt(applianceEvents,20).washer.door'),'closed');
run('openApplianceDialog(); removeApplianceSignal(applianceEvents[0]); $("appliance-dialog").close()');
assert.equal(run('applianceEvents.length'),2);
run('restore(past,future)');
assert.equal(run('applianceEvents.length'),3);
console.log('PASS: frame capture, state lookup, independent signals, export, drafts, split, deletion and undo');

// One synthetic attempt. Only the scheduler can publish a completed version.
import {appendFileSync, writeFileSync} from 'node:fs';
const {file, id, version, feedback, mode, ms, tokens} = JSON.parse(process.argv[2]);
const draft = id + ' v' + version + '\n';
const orphan = () => {
  writeFileSync(file + '.disconnected', String(process.pid), {flag:'wx'});
  process.exit(75);
};
process.once('disconnect', orphan);
writeFileSync(file, draft, {flag:'wx', flush:true});
process.send({writing:true});
if (mode === 'crash') process.exit(73);
const beat = setInterval(() => process.send({heartbeat:true}), 40);

function finish() {
  clearInterval(beat);
  if (mode !== 'fail') {
    appendFileSync(file, (feedback.join('\n') || 'initial') + '\n', {flush:true});
  }
  process.removeListener('disconnect', orphan);
  process.send({tokens}, () => process.exit(mode === 'fail' ? 42 : 0));
}

if (mode === 'hold') process.once('message', finish);
else if (mode !== 'hang') setTimeout(finish, ms);

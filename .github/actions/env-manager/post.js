// Runs at the end of the job, also after a failure or a cancel: prints the instance's events and
// logs, then deletes it. The delete runs even when a log can't be read.
import { envManager } from './api.js';
import { appendSummary, group, input, run } from './runner.js';

// GitHub ends a cancelled job's remaining steps after 5 minutes: the logs get 3 of them and the
// delete gets 100 s.
const LOG_SECONDS = 180;
const DELETE_SECONDS = 100;

run(async () => {
  const id = process.env.STATE_instance_id;
  if (!id) return;
  const api = envManager(input('api_url'), input('api_key'));
  const deadline = AbortSignal.timeout(LOG_SECONDS * 1000);

  await printEvents(api, id, deadline);
  await printLogs(api, id, deadline);
  if (deadline.aborted) console.log(`::warning::stopped reading the logs of ${id} after ${LOG_SECONDS}s`);
  console.log(await api.delete(id, { signal: AbortSignal.timeout(DELETE_SECONDS * 1000) }));
});

async function printEvents(api, id, signal) {
  try {
    const events = await api.fetchEvents(id, { signal });
    await group(`Events of ${id}`, () => {
      for (const event of events) console.log(`${event.at} ${event.stage}: ${event.message}`);
    });
    appendSummary(eventsTable(id, events));
  } catch (error) {
    console.log(`::warning::can't read the events of ${id}: ${error.message}`);
  }
}

function eventsTable(id, events) {
  const cell = (text) => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ');
  return [
    `**Events of ${id}**`,
    '',
    '| Time | Stage | Message |',
    '| --- | --- | --- |',
    ...events.map((event) => `| ${cell(event.at)} | ${cell(event.stage)} | ${cell(event.message)} |`),
    '',
  ].join('\n');
}

// The bite log, then each node's and satellite's; runtimes and genesis patches have no log.
// They are read at once and printed in order.
async function printLogs(api, id, signal) {
  const components = ['bite'];
  try {
    for (const { component } of (await api.get(id, { signal })).components ?? []) {
      if (component.includes('/nodes/') || component.startsWith('satellites/')) components.push(component);
    }
  } catch (error) {
    console.log(`::warning::can't list the components of ${id}: ${error.message}`);
  }
  const logs = components.map((component) => readLog(api, id, component, signal));
  for (const [index, component] of components.entries()) {
    const log = await logs[index];
    await group(`Log of ${component}`, () => console.log(log));
  }
}

async function readLog(api, id, component, signal) {
  try {
    const response = await api.fetchLog(id, component, component === 'bite' ? '' : '?tail=5000', { signal });
    return response.ok ? response.text : `can't read it (${response.status}): ${response.text}`;
  } catch (error) {
    return `can't read it: ${error.message}`;
  }
}

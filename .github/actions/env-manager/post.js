// Runs at the end of the job, also after a failure or a cancel: prints the instance's events and
// logs, then deletes it. A log that can't be read never keeps the instance from being deleted.
import { envManager } from './api.js';
import { appendSummary, group, input, run } from './runner.js';

run(async () => {
  const id = process.env.STATE_instance_id;
  if (!id) return;
  const api = envManager(input('api_url'), input('api_key'));

  await printEvents(api, id);
  await printLog(api, id, 'bite');
  await printComponentLogs(api, id);
  console.log(await api.delete(id));
});

async function printEvents(api, id) {
  try {
    const events = await api.events(id);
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

// Nodes and satellites run in pods; runtimes and genesis patches have no log.
async function printComponentLogs(api, id) {
  let components;
  try {
    components = (await api.get(id)).components ?? [];
  } catch (error) {
    console.log(`::warning::can't list the components of ${id}: ${error.message}`);
    return;
  }
  for (const { component } of components) {
    if (component.includes('/nodes/') || component.startsWith('satellites/')) {
      await printLog(api, id, component, '?tail=5000');
    }
  }
}

async function printLog(api, id, component, query) {
  await group(`Log of ${component}`, async () => {
    try {
      const response = await api.log(id, component, query);
      console.log(response.ok ? response.text : `can't read it (${response.status}): ${response.text}`);
    } catch (error) {
      console.log(`can't read it: ${error.message}`);
    }
  });
}

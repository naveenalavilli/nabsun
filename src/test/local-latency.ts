/**
 * Measures what the bundled model actually costs on a *realistic* request.
 *
 * The other local check proves correctness — the engine runs, the tool is
 * called, the context fits. It says nothing about whether a person waiting in
 * front of the sidebar gets an answer, and that turned out to be the thing that
 * matters: a real sign-in page with the full tool catalogue attached left the
 * assistant blank while the engine spent minutes on prompt processing.
 *
 * Reports time-to-first-token and total, because they are different problems:
 * slow generation still shows progress, slow prompt processing shows nothing.
 *
 *   node dist/test/local-latency.js [pageChars] [qwen|granite]
 */
import path from 'node:path';
import { fitToContext, shapeRequest } from '../main/ai/agent';
import { LocalProvider, bundledPaths } from '../main/ai/providers/local';
import { browserTools } from '../main/ai/tools/browser';
import type { Tool } from '../main/ai/tools/types';
import { tabTools, webTools } from '../main/ai/tools/workspace';
import { DEFAULT_SETTINGS } from '../main/store';
import { isLocalModelId, LOCAL_MODELS } from '../shared/localModel';
import type { ToolSpec } from '../shared/types';

const toSpec = (t: Tool): ToolSpec => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
  risk: t.risk,
  source: t.source,
});

/** Roughly the shape of a real sign-in page's accessibility outline. */
function syntheticPage(chars: number): string {
  const lines: string[] = ['# IAMOnline - Sign In', ''];
  let i = 0;
  while (lines.join('\n').length < chars) {
    lines.push(`- link "Option number ${i} for the account holder" href=/path/${i} [ref=doc-${i}]`);
    lines.push(`  Supporting description text for option ${i}, of the sort a real page carries.`);
    i++;
  }
  return lines.join('\n');
}

async function main() {
  const pageChars = Number(process.argv[2] ?? 6000);
  const model = process.argv[3] ?? 'qwen';
  if (!isLocalModelId(model) || !Number.isSafeInteger(pageChars) || pageChars < 0) {
    throw new Error('Usage: local-latency [pageChars] [qwen|granite]');
  }
  const paths = bundledPaths(null, path.join(__dirname, '..', '..'));
  paths.modelPath = path.join(path.dirname(paths.modelPath), LOCAL_MODELS[model].file);
  const provider = new LocalProvider(
    () => paths,
    () => ({
      contextSize: DEFAULT_SETTINGS.localModel.contextSize,
      // The shipped default (0 = llama.cpp decides). Passing a hand-picked
      // thread count here measured a configuration the app never uses.
      threads: DEFAULT_SETTINGS.localModel.threads,
    }),
  );

  if (!provider.installed) {
    console.log('SKIP  weights not present — run `npm run fetch:model`');
    return;
  }

  // Shaped exactly as the agent shapes it, so this measures the real request.
  const { system, tools, lean } = shapeRequest({
    contextTokens: provider.contextTokens,
    tools: [...browserTools().map(toSpec), ...tabTools().map(toSpec), ...webTools().map(toSpec)],
    vision: false,
  });
  const fitted = fitToContext(
    [
      {
        role: 'user',
        content: [
          { type: 'text', text: pageChars ? 'Which link should I use to open option number 5? Answer in one sentence.' : 'In one sentence, what is a browser bookmark?' },
          ...(pageChars ? [{ type: 'text' as const, text: `<attached_page>\n${syntheticPage(pageChars)}\n</attached_page>` }] : []),
        ],
      },
    ],
    system,
    tools,
    provider.contextTokens,
  );

  const promptChars =
    system.length + JSON.stringify(tools).length + JSON.stringify(fitted.messages).length;
  console.log(`model          : ${LOCAL_MODELS[model].name}`);
  console.log(`context window : ${provider.contextTokens} tokens`);
  console.log(`tools          : ${tools.length}${lean ? ' (lean set)' : ' (full set)'}`);
  console.log(`prompt         : ~${promptChars} chars (~${Math.ceil(promptChars / 3.4)} tokens)`);
  console.log(`threads        : ${DEFAULT_SETTINGS.localModel.threads || 'llama.cpp default'}`);
  console.log('');

  const started = Date.now();
  const signal = AbortSignal.timeout(600_000);
  let firstToken = 0;
  let incrementalProgress = false;
  let text = '';
  const calls: string[] = [];

  try {
    await provider.prepare(signal);
    console.log(`engine startup       : ${((Date.now() - started) / 1000).toFixed(1)}s`);
    for await (const event of provider.stream({
      model: LOCAL_MODELS[model].name,
      system,
      messages: fitted.messages,
      tools,
      maxTokens: fitted.maxOutputTokens,
      thinking: false,
      signal,
      conversationKey: 'latency',
    })) {
      if (!firstToken && (event.type === 'text' || event.type === 'tool_use')) {
        firstToken = Date.now() - started;
        console.log(`time to first output : ${(firstToken / 1000).toFixed(1)}s`);
      }
      if (event.type === 'prompt_progress') {
        incrementalProgress ||= !firstToken && event.percent < 100;
        console.log(`prompt processed     : ${event.percent}% at ${((Date.now() - started) / 1000).toFixed(1)}s`);
      }
      if (event.type === 'text') text += event.delta;
      if (event.type === 'tool_use') calls.push(event.name);
    }
  } finally {
    provider.stop();
  }

  const total = Date.now() - started;
  console.log(`total turn           : ${(total / 1000).toFixed(1)}s`);
  console.log(`tool calls           : ${JSON.stringify(calls)}`);
  console.log(`text                 : ${JSON.stringify(text.slice(0, 200))}`);
  if (!firstToken || (!text.trim() && !calls.length)) throw new Error('The local model returned no usable output.');
  if (model === 'granite' && pageChars >= 4000 && !incrementalProgress) {
    throw new Error('Granite did not report progress before answering the page question.');
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

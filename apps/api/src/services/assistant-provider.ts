import { z } from 'zod';
import { assistantEndpointSchema, type CustomerDraft, type TaskReview } from '@crm-studio/shared';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { requestPublicUrl, validateWebhookUrlSyntax } from '../lib/ssrf.js';
import type { AssistantProvider } from './assistant.js';

export const storedConnection = assistantEndpointSchema.extend({ apiKeyEnc: z.string().nullable() });
type Connection = z.infer<typeof storedConnection>;

const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().trim().toLowerCase() }) })).min(1),
});

const followUps = {
  confirm: 'Confirm the next step with the customer.',
  meeting: 'Review the approved meeting outcomes with the customer.',
  owner: 'Check who owns the next open action.',
  history: 'Check whether the recent activities need follow-up.',
};

export class AssistantConnector {
  constructor(
    private readonly key: string,
    private readonly request = requestPublicUrl,
  ) {}

  async connect(endpoint: Omit<Connection, 'apiKeyEnc'>, apiKey?: string): Promise<Connection> {
    const connection = storedConnection.parse({ ...endpoint, apiKeyEnc: apiKey ? encryptSecret(apiKey, this.key) : null });
    await this.task(connection, { status: 'todo', priority: 'high', assigned: false, scheduled: true });
    return connection;
  }

  // Only accept a code from the applicable choices. Provider text is never rendered or executed.
  private async choose<T extends string>(connection: Connection, prompt: string, facts: Record<string, string | boolean | number>, choices: T[]): Promise<T> {
    const { baseUrl, model, tokenParameter, apiKeyEnc } = connection;
    const url = baseUrl + '/chat/completions';
    if (validateWebhookUrlSyntax(url, { requireHttps: true })) throw new Error('Invalid endpoint');
    const response = await this.request(url, {
      method: 'POST',
      requireHttps: true,
      maxBytes: 64 * 1024,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKeyEnc ? { Authorization: 'Bearer ' + decryptSecret(apiKeyEnc, this.key) } : {}),
      },
      body: JSON.stringify({
        model,
        [tokenParameter]: 512,
        messages: [
          {
            role: 'user',
            content: [prompt, JSON.stringify(facts), 'Reply with exactly one of these words, without punctuation or explanation: ' + choices.join(', ')].join(
              '\n',
            ),
          },
        ],
      }),
    });
    if (response.status !== 200) throw new Error('Provider unavailable');
    const code = completion.parse(JSON.parse(response.bytes.toString())).choices[0]!.message.content;
    const match = choices.find(choice => choice === code);
    if (!match) throw new Error('Invalid suggestion');
    return match;
  }

  task(connection: Connection, task: Parameters<AssistantProvider>[0]) {
    const options: TaskReview['suggestion'][] = [];
    if (task.status === 'done') options.push('complete');
    else {
      if (!task.assigned) options.push('assign');
      if (!task.scheduled) options.push('schedule');
      if (task.status === 'review') options.push('review');
      if (task.priority === 'urgent' || task.priority === 'high') options.push('prioritize');
      if (task.assigned && task.scheduled) options.push('check');
    }
    return this.choose(connection, 'Choose the most useful next step for this task.', task, options);
  }

  communication(connection: Connection, facts: { kind: 'proposal' | 'reply' | 'knowledge'; topic: string; matched: boolean }) {
    return this.choose(
      connection,
      'Choose an email approach. specific = ask a focused question about the topic or source, open = invite broader feedback about next steps.',
      facts,
      ['specific', 'open'] as const,
    );
  }

  async followUp(connection: Connection, sources: CustomerDraft['sources']) {
    const count = (kind: 'meeting' | 'activity' | 'next') => sources.filter(s => s.kind === kind).length;
    const facts = { completedActivities: count('activity'), approvedMeetings: count('meeting'), openActions: count('next') };
    const options: (keyof typeof followUps)[] = ['confirm'];
    if (facts.approvedMeetings) options.push('meeting');
    if (facts.completedActivities) options.push('history');
    if (facts.openActions) options.push('owner');
    const code = await this.choose(
      connection,
      'Choose a customer follow-up. confirm = agree on next step, meeting = review meeting outcomes, history = check recent activities, owner = verify responsibility for an open action.',
      facts,
      options,
    );
    return followUps[code];
  }
}

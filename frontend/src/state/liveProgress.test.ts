import { expect, it, vi } from 'vitest';
import { onVoiceStage, reportVoiceStage } from './liveProgress';

it('озвучивает только известные этапы, не передаёт пути и текст', () => {
  const receive = vi.fn();
  const off = onVoiceStage(receive);
  reportVoiceStage('tool.call', 'file.read');
  reportVoiceStage('agent.status', 'личное');
  reportVoiceStage('tool.call', 'file.write_patch');
  reportVoiceStage('tool.call', 'quality.run');
  reportVoiceStage('agent.input_required');
  reportVoiceStage('turn.cancelled');
  off();
  reportVoiceStage('turn.completed');
  expect(receive.mock.calls).toEqual([['reading'], ['editing'], ['testing'], ['waiting'], ['stopped']]);
});

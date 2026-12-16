import {intake} from './policies.mjs';

// Q29 fixture only. The caller supplies the source, origin and stable request ID.
// Match one whole instruction. Never extract commands from a longer conversation.
// intake owns the vocabulary and key. The caller still owns persistent deduplication.
export function intakeMessage(request) {
  if (request?.origin !== 'explicit' || typeof request.instruction !== 'string') return null;
  const instruction = request.instruction.trim()
    .replace(/^请[ \t　]*/u, '')
    .replace(/[。！.!]$/u, '')
    .trim();
  return intake({...request, instruction});
}

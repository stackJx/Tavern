import type { Persona } from '@tavern/shared';
import { json, segment, upload } from './client';

const path = (id: string) => '/personas/' + segment(id);
export const personasApi = {
  list: () => json<Persona[]>('/personas'),
  create: (input: Partial<Persona>) => json<Persona>('/personas', 'POST', input),
  update: (id: string, input: Partial<Persona>) => json<Persona>(path(id), 'PATCH', input),
  remove: (id: string) => json(path(id), 'DELETE'),
  avatar: (id: string, file: File) => upload<Persona>(path(id) + '/avatar', file),
};

import { preview } from '../../../src/web/pages/profile.tsx';
import { serve } from '../../_lib/serve.tsx';

export default function Page() {
  return serve(preview);
}

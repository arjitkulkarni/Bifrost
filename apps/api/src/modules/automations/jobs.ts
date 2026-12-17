import { registerJobHandler } from '../../jobs/registry';
import { deliverEvent } from './deliver';

registerJobHandler('outbound.deliver', deliverEvent);

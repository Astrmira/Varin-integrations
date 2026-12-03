import { enterpriseHost } from '../../../shared/enterprise-host.js';
import source from '../varin.extension.json' with { type: 'json' };
import { DingClient } from './client.js';

export default enterpriseHost(source, app => new DingClient(app), 3500);

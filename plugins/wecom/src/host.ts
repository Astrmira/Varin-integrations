import { enterpriseHost } from '../../../shared/enterprise-host.js';
import source from '../varin.extension.json' with { type: 'json' };
import { WeComClient } from './client.js';

export default enterpriseHost(source, app => new WeComClient(app), 20_480, Buffer.byteLength);

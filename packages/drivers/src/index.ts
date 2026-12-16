/** Drivers bundled with FiberCore, in registry order. */
import type { Driver } from '../../driver-sdk/src/index.ts';
import { huaweiDriver } from './huawei/driver.ts';
import { genericSnmpDriver } from './generic-snmp.ts';

export const BUNDLED_DRIVERS: readonly Driver[] = [huaweiDriver, genericSnmpDriver];
export { huaweiDriver, detectHuawei } from './huawei/driver.ts';
export { genericSnmpDriver, SYS } from './generic-snmp.ts';
export { huaweiSimulator, defaultHuaweiState, type HuaweiSimState } from './huawei/simulator.ts';
export * as huaweiParse from './huawei/parse.ts';

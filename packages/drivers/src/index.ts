/** Drivers bundled with FiberCore, in registry order. */
import type { Driver } from '../../driver-sdk/src/index.ts';
import { huaweiDriver } from './huawei/driver.ts';
import { zteDriver } from './zte/driver.ts';
import { genericSnmpDriver } from './generic-snmp.ts';

export const BUNDLED_DRIVERS: readonly Driver[] = [huaweiDriver, zteDriver, genericSnmpDriver];
export { huaweiDriver, detectHuawei } from './huawei/driver.ts';
export { zteDriver, detectZte } from './zte/driver.ts';
export { genericSnmpDriver, SYS } from './generic-snmp.ts';
export { huaweiSimulator, defaultHuaweiState, type HuaweiSimState } from './huawei/simulator.ts';
export { zteSimulator, defaultZteState, type ZteSimState } from './zte/simulator.ts';
export * as huaweiParse from './huawei/parse.ts';
export * as zteParse from './zte/parse.ts';

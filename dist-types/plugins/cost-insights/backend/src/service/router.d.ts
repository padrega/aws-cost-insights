/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License").
 * You may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *   http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import express from 'express';
import { CostInsightsAwsService } from './types';
import { CacheService, HttpAuthService, LoggerService } from '@backstage/backend-plugin-api';
import { CostInsightsAwsConfig } from '../config';
import { Config } from '@backstage/config';
export interface RouterOptions {
    logger: LoggerService;
    costInsightsAwsService: CostInsightsAwsService;
    httpAuth: HttpAuthService;
    cache: CacheService;
    config: CostInsightsAwsConfig;
    rootConfig: Config;
}
export declare function createRouter(options: RouterOptions): Promise<express.Router>;
export * from './CostExplorerCostInsightsAwsService';

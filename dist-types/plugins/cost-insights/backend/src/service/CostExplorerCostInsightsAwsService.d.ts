/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License").
 * You may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { CostExplorerClient, Granularity } from '@aws-sdk/client-cost-explorer';
import { Cost } from '@backstage-community/plugin-cost-insights-common';
import { CompoundEntityRef } from '@backstage/catalog-model';
import { CostInsightsAwsService } from './types';
import { AwsCredentialsManager } from '@backstage/integration-aws-node';
import { BackstageCredentials, LoggerService } from '@backstage/backend-plugin-api';
import { CostInsightsAwsConfig } from '../config';
import { CatalogService } from '@backstage/plugin-catalog-node';
import { CostInsightsCache } from '../cache';
export declare class CostExplorerCostInsightsAwsService implements CostInsightsAwsService {
    private readonly logger;
    private readonly catalogService;
    private readonly costExplorerClient;
    private readonly config;
    private readonly cacheClient;
    constructor(logger: LoggerService, catalogService: CatalogService, costExplorerClient: CostExplorerClient, config: CostInsightsAwsConfig, cacheClient: CostInsightsCache);
    static fromConfig(config: CostInsightsAwsConfig, options: {
        catalogService: CatalogService;
        logger: LoggerService;
        credentialsManager: AwsCredentialsManager;
        cacheClient: CostInsightsCache;
    }): Promise<CostExplorerCostInsightsAwsService>;
    getCatalogEntityRangeCost(options: {
        entityRef: CompoundEntityRef;
        startDate: Date;
        endDate: Date;
        granularity: Granularity;
        credentials: BackstageCredentials;
    }): Promise<Cost>;
    getCatalogEntityDailyCost(options: {
        entityRef: CompoundEntityRef;
        intervals: string;
        credentials: BackstageCredentials;
    }): Promise<Cost>;
    private getAggregations;
    private getGroupedAggregations;
    private getAccountMap;
    private formatDate;
    private parseInterval;
    private changeOf;
    private trendlineOf;
}
export declare const costInsightsAwsServiceRef: import("@backstage/backend-plugin-api").ServiceRef<CostInsightsAwsService, "plugin", "singleton">;

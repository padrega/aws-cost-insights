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

import {
  CostExplorerClient,
  Expression,
  GetCostAndUsageCommand,
  Granularity,
  GroupDefinition,
  GroupDefinitionType,
  GetDimensionValuesCommand,
} from '@aws-sdk/client-cost-explorer';
import {
  COST_INSIGHTS_AWS_COST_CATEGORY_ANNOTATION,
  COST_INSIGHTS_AWS_TAGS_ANNOTATION,
  COST_INSIGHTS_AWS_ACCOUNT_NAME_ANNOTATION,
} from '@aws/plugin-cost-insights-common';
import {
  ChangeStatistic,
  Cost,
  DateAggregation,
  Trendline,
} from '@backstage-community/plugin-cost-insights-common';
import {
  AWS_SDK_CUSTOM_USER_AGENT,
  getOneOfEntityAnnotations,
} from '@aws/aws-core-plugin-for-backstage-common';
import {
  CompoundEntityRef,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import { CostInsightsAwsService } from './types';
import {
  AwsCredentialsManager,
  DefaultAwsCredentialsManager,
} from '@backstage/integration-aws-node';
import {
  BackstageCredentials,
  coreServices,
  createServiceFactory,
  createServiceRef,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { AwsCredentialIdentityProvider } from '@aws-sdk/types';
import * as regression from 'regression';
import { DataPoint } from 'regression';
import { CostInsightsAwsConfig } from '../config';
import { DateTime, Duration as LuxonDuration } from 'luxon';
import { readCostInsightsAwsConfig } from '../config';
import {
  catalogServiceRef,
  CatalogService,
} from '@backstage/plugin-catalog-node';
import { CostInsightsCache } from '../cache';

export class CostExplorerCostInsightsAwsService
  implements CostInsightsAwsService {
  public constructor(
    private readonly logger: LoggerService,
    private readonly catalogService: CatalogService,
    private readonly costExplorerClient: CostExplorerClient,
    private readonly config: CostInsightsAwsConfig,
    private readonly cacheClient: CostInsightsCache,
  ) { }

  static async fromConfig(
    config: CostInsightsAwsConfig,
    options: {
      catalogService: CatalogService;
      logger: LoggerService;
      credentialsManager: AwsCredentialsManager;
      cacheClient: CostInsightsCache;
    },
  ) {
    const { region, accountId } = config.costExplorer;

    const { credentialsManager } = options;

    let credentialProvider: AwsCredentialIdentityProvider;

    if (accountId) {
      credentialProvider = (
        await credentialsManager.getCredentialProvider({ accountId })
      ).sdkCredentialProvider;
    } else {
      credentialProvider = (await credentialsManager.getCredentialProvider())
        .sdkCredentialProvider;
    }

    const costExplorerClient = new CostExplorerClient({
      region: region,
      customUserAgent: AWS_SDK_CUSTOM_USER_AGENT,
      credentialDefaultProvider: () => credentialProvider,
    });

    return new CostExplorerCostInsightsAwsService(
      options.logger,
      options.catalogService,
      costExplorerClient,
      config,
      options.cacheClient,
    );
  }

  public async getCatalogEntityRangeCost(options: {
    entityRef: CompoundEntityRef;
    startDate: Date;
    endDate: Date;
    granularity: Granularity;
    credentials: BackstageCredentials;
  }): Promise<Cost> {
    const { entityRef, credentials, startDate, endDate, granularity } = options;

    this.logger.debug(`Fetch ${granularity} costs for ${entityRef}`);

    const entity = await this.catalogService.getEntityByRef(entityRef, {
      credentials,
    });

    if (!entity) {
      throw new Error(
        `Couldn't find entity with name: ${stringifyEntityRef(entityRef)}`,
      );
    }

    const annotation = getOneOfEntityAnnotations(entity, [
      COST_INSIGHTS_AWS_COST_CATEGORY_ANNOTATION,
      COST_INSIGHTS_AWS_TAGS_ANNOTATION,
      COST_INSIGHTS_AWS_ACCOUNT_NAME_ANNOTATION,
    ]);

    if (!annotation) {
      throw new Error('Annotation not found on entity');
    }

    let filter: Expression;

    if (annotation.name === COST_INSIGHTS_AWS_ACCOUNT_NAME_ANNOTATION) {
      const accountNames = annotation.value.split(',').map((n: string) => n.trim());
      const accountMap = await this.getAccountMap();
      const mappedIds = accountNames.map((name: string) => {
        const id = Object.keys(accountMap).find((key: string) => accountMap[key] === name);
        if (!id) {
          this.logger.warn(`Could not find AWS Account ID for account name: ${name}`);
        }
        return id;
      }).filter((id: string | undefined) => id !== undefined) as string[];

      if (mappedIds.length === 0) {
        throw new Error(`Could not find AWS Account IDs for the provided account names: ${annotation.value}`);
      }

      filter = {
        Dimensions: {
          Key: 'LINKED_ACCOUNT',
          Values: mappedIds,
        },
      };
    } else {
      const filterType =
        annotation.name === COST_INSIGHTS_AWS_TAGS_ANNOTATION
          ? 'Tags'
          : 'CostCategories';

      const filters = annotation.value.split(',').map((e: string) => {
        const parts = e.split('=');

        return {
          [filterType]: {
            Key: parts[0],
            Values: [parts[1]],
          },
        };
      });

      if (filters.length > 1) {
        filter = {
          And: filters,
        };
      } else {
        filter = filters[0];
      }
    }

    const costMetric = this.config.costExplorer.costMetric;

    const root = await this.getAggregations(
      entity.metadata.name,
      filter,
      costMetric,
      granularity,
      startDate,
      endDate,
    );

    const promises = [];

    const groupedCosts: Record<string, Cost[]> | undefined = {};

    for (const entityGroup of this.config.entityGroups) {
      if (entityGroup.kind === entity.kind) {
        for (const group of entityGroup.groups) {
          promises.push(
            this.getGroupedAggregations(
              filter,
              costMetric,
              [
                {
                  Type: group.type as GroupDefinitionType,
                  Key: group.key as GroupDefinition['Key'],
                },
              ],
              granularity,
              startDate,
              endDate,
            ).then(e => {
              return {
                name: group.name,
                costs: e,
              };
            }),
          );
        }
      }
    }

    await Promise.all(promises).then(values => {
      for (const result of values) {
        groupedCosts[result.name] = result.costs;
      }
    });

    root.groupedCosts = groupedCosts;

    return root;
  }

  public async getCatalogEntityDailyCost(options: {
    entityRef: CompoundEntityRef;
    intervals: string;
    credentials: BackstageCredentials;
  }): Promise<Cost> {
    const { startDate, endDate } = this.parseInterval(options.intervals);

    return this.getCatalogEntityRangeCost({
      ...options,
      startDate,
      endDate,
      granularity: Granularity.DAILY,
    });
  }

  private async getAggregations(
    id: string,
    filter: Expression | undefined,
    costMetric: string,
    granularity: Granularity,
    startDate: Date,
    endDate: Date,
  ): Promise<Cost> {
    const response = await this.costExplorerClient.send(
      new GetCostAndUsageCommand({
        TimePeriod: {
          Start: this.formatDate(endDate),
          End: this.formatDate(startDate),
        },
        Granularity: granularity,
        Metrics: [costMetric],
        Filter: filter,
      }),
    );

    const aggregation = response.ResultsByTime!.map((result: any) => {
      return {
        date: result.TimePeriod!.Start!,
        amount: parseFloat(result.Total![costMetric].Amount!),
      };
    });

    return {
      id,
      aggregation,
      change: this.changeOf(aggregation),
      trendline: this.trendlineOf(aggregation),
    } as Cost;
  }

  private async getGroupedAggregations(
    filter: Expression | undefined,
    costMetric: string,
    groupBy: GroupDefinition[] | undefined,
    granularity: Granularity,
    startDate: Date,
    endDate: Date,
  ): Promise<Cost[]> {
    const response = await this.costExplorerClient.send(
      new GetCostAndUsageCommand({
        TimePeriod: {
          Start: this.formatDate(endDate),
          End: this.formatDate(startDate),
        },
        Granularity: granularity,
        Metrics: [costMetric],
        Filter: filter,
        GroupBy: groupBy,
      }),
    );

    const isGroupedByLinkedAccount = groupBy?.some(
      (g: GroupDefinition) => g.Type === 'DIMENSION' && g.Key === 'LINKED_ACCOUNT'
    );
    const accountMap = isGroupedByLinkedAccount ? await this.getAccountMap() : {};

    const aggregations: Record<string, DateAggregation[]> = {};

    for (let i = 0; i < response.ResultsByTime!.length; i++) {
      const result = response.ResultsByTime![i];
      const resultDate = result.TimePeriod!.Start!;

      for (let j = 0; j < result.Groups!.length; j++) {
        const groupResult = result.Groups![j];

        let key = groupResult.Keys![0];
        if (isGroupedByLinkedAccount && accountMap[key]) {
          key = accountMap[key];
        }

        if (!aggregations[key]) {
          aggregations[key] = [];
        }

        aggregations[key].push({
          date: resultDate,
          amount: parseFloat(groupResult.Metrics![costMetric].Amount!),
        });
      }
    }

    return Promise.resolve(
      Object.entries(aggregations).map(([k, v]) => {
        return {
          id: k,
          aggregation: v,
          change: undefined,
          trendline: undefined,
        } as Cost;
      }),
    );
  }

  private async getAccountMap(): Promise<Record<string, string>> {
    const cacheKey = 'account-map';
    const cached = await this.cacheClient.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }

    const map: Record<string, string> = {};
    let npt: string | undefined;

    do {
      const response = await this.costExplorerClient.send(
        new GetDimensionValuesCommand({
          Dimension: 'LINKED_ACCOUNT',
          TimePeriod: {
            Start: this.formatDate(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)),
            End: this.formatDate(new Date(Date.now() + 24 * 60 * 60 * 1000)),
          },
          NextPageToken: npt,
        })
      );

      response.DimensionValues?.forEach((v: any) => {
        if (v.Value && v.Attributes?.description) {
          map[v.Value] = v.Attributes.description;
        }
      });

      npt = response.NextPageToken;
    } while (npt);

    await this.cacheClient.set(cacheKey, JSON.stringify(map));
    return map;
  }

  private formatDate(date: Date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
  }

  private parseInterval(intervals: string) {
    const parts = intervals.split('/');

    if (parts.length !== 3) {
      throw new Error(`Incorrect interval for ${intervals}`);
    }

    const regex = /R(\d+)/;
    const match = parts[0].match(regex);

    if (!match || !match[1]) {
      throw new Error(`Failed to parse repeating interval ${parts[0]}`);
    }

    const repeat = parseInt(match[1], 10);

    const duration = LuxonDuration.fromISO(parts[1]).mapUnits((x: number) => x * repeat);

    const endDate = DateTime.fromISO(parts[2]);
    const startDate = endDate.minus(duration);

    return {
      endDate: startDate.toUTC().toJSDate(),
      startDate: endDate.toUTC().toJSDate(),
    };
  }

  private changeOf(aggregation: DateAggregation[]): ChangeStatistic {
    const firstAmount = aggregation.length ? aggregation[0].amount : 0;
    const lastAmount = aggregation.length
      ? aggregation[aggregation.length - 1].amount
      : 0;

    if (!firstAmount || !lastAmount) {
      return {
        amount: lastAmount - firstAmount,
      };
    }

    return {
      ratio: (lastAmount - firstAmount) / firstAmount,
      amount: lastAmount - firstAmount,
    };
  }

  private trendlineOf(aggregation: DateAggregation[]): Trendline {
    const data: ReadonlyArray<DataPoint> = aggregation.map(a => [
      Date.parse(a.date) / 1000,
      a.amount,
    ]);
    const result = regression.linear(data, { precision: 5 });
    return {
      slope: result.equation[0],
      intercept: result.equation[1],
    };
  }
}

export const costInsightsAwsServiceRef =
  createServiceRef<CostInsightsAwsService>({
    id: 'cost-insights-aws.api',
    defaultFactory: async (service: any) =>
      createServiceFactory({
        service,
        deps: {
          logger: coreServices.logger,
          config: coreServices.rootConfig,
          catalogService: catalogServiceRef,
          cache: coreServices.cache,
        },
        async factory({ logger, config, catalogService, cache }: any) {
          const pluginConfig = readCostInsightsAwsConfig(config);

          const cacheClient = CostInsightsCache.fromConfig(pluginConfig, { cache, logger });

          const impl = await CostExplorerCostInsightsAwsService.fromConfig(
            pluginConfig,
            {
              catalogService,
              logger,
              credentialsManager:
                DefaultAwsCredentialsManager.fromConfig(config),
              cacheClient,
            },
          );

          return impl;
        },
      }),
  });

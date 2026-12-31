import type {
  EntityConfiguration,
  FieldTransformerMap,
  IEntityDatabaseAdapterProvider,
} from '@expo/entity';
import {
  computeIfAbsent,
  EntityDatabaseAdapter,
  getDatabaseFieldForEntityField,
  pick,
} from '@expo/entity';
import { v4 as uuidv4 } from 'uuid';

const dbObjectsByTable = new Map<string, Readonly<{ [key: string]: any }>[]>();

export class InMemoryDatabaseAdapterProvider implements IEntityDatabaseAdapterProvider {
  getDatabaseAdapter<TFields extends Record<string, any>, TIDField extends keyof TFields>(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
  ): EntityDatabaseAdapter<TFields, TIDField> {
    return new InMemoryDatabaseAdapter(entityConfiguration);
  }
}

/**
 * In-memory database adapter for entity for the purposes of this example. Normally `@expo/entity-database-adapter-knex`
 * or another production adapter would be used. Very similar to StubDatabaseAdapter but shared in a way more akin to a normal database.
 */
class InMemoryDatabaseAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> extends EntityDatabaseAdapter<TFields, TIDField> {
  private getObjectCollectionForTable(tableName: string): Readonly<{ [key: string]: any }>[] {
    return computeIfAbsent(dbObjectsByTable, tableName, () => []);
  }

  protected getFieldTransformerMap(): FieldTransformerMap {
    return new Map();
  }

  protected async fetchManyWhereInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuples: (readonly any[])[],
  ): Promise<object[]> {
    const objectCollection = this.getObjectCollectionForTable(tableName);
    const results = tableTuples.reduce((acc, tableTuple) => {
      return acc.concat(
        objectCollection.filter((obj) => {
          return tableColumns.every((tableColumn, index) => {
            return obj[tableColumn] === tableTuple[index];
          });
        }),
      );
    }, []);
    return [...results];
  }

  protected override async fetchOneWhereInternalAsync(
    queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuple: readonly any[],
  ): Promise<object | null> {
    const results = await this.fetchManyWhereInternalAsync(
      queryInterface,
      tableName,
      tableColumns,
      [tableTuple],
    );
    return results[0] ?? null;
  }

  protected async insertInternalAsync(
    _queryInterface: any,
    tableName: string,
    object: object,
  ): Promise<object[]> {
    const configurationPrivate = this['entityConfiguration'];
    const idField = getDatabaseFieldForEntityField(
      configurationPrivate,
      configurationPrivate.idField,
    );
    const objectToInsert = {
      [idField]: uuidv4(),
      ...object,
    };
    this.getObjectCollectionForTable(tableName).push(objectToInsert);
    return [objectToInsert];
  }

  protected async updateInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    object: object,
    columnsToReturn: readonly string[] = [],
  ): Promise<{ updatedRowCount: number; objectBefore?: object }> {
    // SQL does not support empty updates, mirror behavior here for better test simulation
    if (Object.keys(object).length === 0) {
      throw new Error(`Empty update (${tableIdField} = ${id})`);
    }

    const objectCollection = this.getObjectCollectionForTable(tableName);
    const objectIndex = objectCollection.findIndex((obj) => {
      return obj[tableIdField] === id;
    });

    // SQL updates to a nonexistent row succeed but affect 0 rows,
    // mirror that behavior here for better test simulation
    if (objectIndex < 0) {
      return { updatedRowCount: 0 };
    }

    const objectBefore = objectCollection[objectIndex]!;
    objectCollection[objectIndex] = {
      ...objectBefore,
      ...object,
    };
    return columnsToReturn.length === 0
      ? { updatedRowCount: 1 }
      : { updatedRowCount: 1, objectBefore: pick(objectBefore, columnsToReturn) };
  }

  protected async deleteInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    columnsToReturn: readonly string[] = [],
  ): Promise<{ deletedRowCount: number; deletedObject?: object }> {
    const objectCollection = this.getObjectCollectionForTable(tableName);
    const objectIndex = objectCollection.findIndex((obj) => {
      return obj[tableIdField] === id;
    });

    // SQL deletes to a nonexistent row succeed and affect 0 rows,
    // mirror that behavior here for better test simulation
    if (objectIndex < 0) {
      return { deletedRowCount: 0 };
    }

    const [deletedObject] = objectCollection.splice(objectIndex, 1);
    return columnsToReturn.length === 0
      ? { deletedRowCount: 1 }
      : { deletedRowCount: 1, deletedObject: pick(deletedObject!, columnsToReturn) };
  }
}

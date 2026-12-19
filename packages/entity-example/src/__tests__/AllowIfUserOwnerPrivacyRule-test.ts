import { Entity, EntityAuthorizationAction } from '@expo/entity';
import type { Case } from '@expo/entity-testing-utils';
import {
  createUnitTestEntityCompanionProvider,
  describePrivacyPolicyRuleWithAsyncTestCase,
  StubQueryContextProvider,
} from '@expo/entity-testing-utils';

import { AllowIfUserOwnerPrivacyRule } from '../entities/AllowIfUserOwnerPrivacyRule.ts';
import type { ExampleViewerContext } from '../viewerContexts.ts';
import { UserViewerContext } from '../viewerContexts.ts';

type OwnedFields = {
  id: string;
  ownerID: string | number | null | undefined;
};

class OwnedEntity extends Entity<OwnedFields, 'id', ExampleViewerContext> {}

const createCaseAsync = async (
  userID: string,
  ownerID: OwnedFields['ownerID'],
): Promise<Case<OwnedFields, 'id', ExampleViewerContext, OwnedEntity>> => {
  const viewerContext = new UserViewerContext(createUnitTestEntityCompanionProvider(), userID);
  const fields = { id: 'entity-id', ownerID };
  return {
    viewerContext,
    queryContext: new StubQueryContextProvider().getQueryContext(),
    evaluationContext: {
      previousValue: null,
      cascadingDeleteCause: null,
      action: EntityAuthorizationAction.READ,
    },
    entity: new OwnedEntity({
      viewerContext,
      id: fields.id,
      databaseFields: fields,
      selectedFields: fields,
    }),
  };
};

describePrivacyPolicyRuleWithAsyncTestCase(
  new AllowIfUserOwnerPrivacyRule<OwnedFields, 'id', OwnedEntity>('ownerID'),
  {
    allowCases: new Map([
      ['viewer is the owner', () => createCaseAsync('user', 'user')],
      ['viewer is the owner and the owner ID is zero', () => createCaseAsync('0', 0)],
    ]),
    skipCases: new Map([
      ['viewer is not the owner', () => createCaseAsync('user', 'other-user')],
      ['owner is null and the viewer ID is the string null', () => createCaseAsync('null', null)],
      [
        'owner is undefined and the viewer ID is the string undefined',
        () => createCaseAsync('undefined', undefined),
      ],
    ]),
  },
);

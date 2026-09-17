#pragma once
/*-*begin $area1*-*/
//这里填写类上方的手写内容
/*-*end $area1*-*/

#include "CoreMinimal.h"
#include "Engine/DataTable.h"
#include "ItemConfig.generated.h"



/**
 * 给出生成的Item.xlsx文件的路径 Item.xlsx
 * 创建时间：2026-09-16 16:50:35
 */
USTRUCT(BlueprintType)
struct FItemConfig : public FTableRowBase
{
	GENERATED_BODY()

	/*-*begin $area2*-*/
	//这里填写类里面的手写内容
	/*-*end $area2*-*/

	/**
	 * 物品ID  
	 */
	UPROPERTY(EditDefaultsOnly, BlueprintReadWrite)
	int32 ItemID = 0;

	/**
	 * 物品名称  
	 */
	UPROPERTY(EditDefaultsOnly, BlueprintReadWrite)
	FString ItemName = TEXT("");

	/**
	 * 是否装备  
	 */
	UPROPERTY(EditDefaultsOnly, BlueprintReadWrite)
	bool IsEquippable = false;

	/**
	 * 初始位置  
	 */
	UPROPERTY(EditDefaultsOnly, BlueprintReadWrite)
	FVector InitialPosition;
};

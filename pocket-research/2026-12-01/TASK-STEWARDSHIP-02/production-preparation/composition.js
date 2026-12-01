"use strict";
// No import from the normal runtime. No new listener, connector or database.
const {createIsolatedTaskApplication}=require("../surface.js");
const {createProductionPolicy}=require("./policy.js");
const {createProjectDocumentsApplication}=require("../../../../sync-service/pocket-project-documents-application.js");
const {createProjectDocumentsJwtTokenVerifier}=require("../../../../sync-service/pocket-project-documents-auth.js");
function createDormantComposition({config,store}){
 return createProjectDocumentsApplication({config,store,tokenVerifier:createProjectDocumentsJwtTokenVerifier(config)});
}
// Deliberately NOT an activation function. Review the exact inputs and compose in the
// existing runtime only after actual authenticated producers and cutover are verified.
function prepareComposition({config,pool,store}){
 const taskReadScope="pocket.task-stewardship.read";
 const taskWriteScope="pocket.task-stewardship.write";
 if(!config||!pool||!store||new Set([config.readScope,config.writeScope,taskReadScope,taskWriteScope]).size!==4)throw Error("TASK_CONFIGURATION");
 const scopedConfig=Object.freeze({...config,taskReadScope,taskWriteScope});
 const policy=createProductionPolicy({pool,config:scopedConfig});
 // Use the same verified optional surface without enabling it. No task tool exposure.
 const application=createIsolatedTaskApplication({config:scopedConfig,store,pool,policy,enabled:false});
 return Object.freeze({application,scopedConfig,policy});
}
module.exports=Object.freeze({createDormantComposition,prepareComposition});

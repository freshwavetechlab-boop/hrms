import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'

const exports={}
new Function('exports',ts.transpileModule(readFileSync(new URL('../src/utils/employeeClientOptions.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(exports)
const {employeeClientOptions}=exports
const clients=[{id:7,name:'Research Office',isActive:true},{id:8,name:'Empty client',isActive:true},{id:9,name:'Another location',isActive:true}]

test('Employee Master lists individual clients with no All option, including empty clients',()=>{
 const rows=[{id:1,clientId:7,isActive:true},{id:2,clientId:7,isActive:true},{id:3,clientId:9,isActive:true}]
 const options=employeeClientOptions(clients,rows)
 assert.deepEqual(options.map(row=>[row.value,row.count]),[[7,2],[8,0],[9,1]])
 assert.equal(options.find(row=>row.value===9).label,'Another location')
})

test('duplicate, inactive and out-of-scope records never inflate or leak client counts',()=>{
 const rows=[{id:1,clientId:7,isActive:true},{id:1,clientId:7,isActive:true},{id:2,clientId:7,isActive:false},{id:3,clientId:99,isActive:true},{id:0,clientId:8,isActive:true}]
 assert.deepEqual(employeeClientOptions([...clients,{id:10,name:'Inactive',isActive:false}],rows).map(row=>[row.value,row.count]),[[7,1],[8,0],[9,0]])
})

test('client names appear before roster data arrives and later counts do not change the selected client value',()=>{
 const early=employeeClientOptions(clients,[]),late=employeeClientOptions(clients,[{id:1,clientId:7,isActive:true}])
 assert.deepEqual(early.map(row=>row.value),late.map(row=>row.value))
 assert.equal(early.find(row=>row.value===7).label,'Research Office')
 assert.equal(late.find(row=>row.value===7).count,1)
})

test('only a loaded client uses live roster counts, while the Org Structure overview uses metadata',()=>{
 const summaries=clients.map((client,index)=>({...client,activeEmployeeCount:[12,0,7][index]}))
 assert.deepEqual(employeeClientOptions(summaries,[],{loadedClientId:7}).map(row=>[row.value,row.count]),[[7,0],[8,0],[9,7]])
 assert.deepEqual(employeeClientOptions(summaries,[],{includeAll:true}).map(row=>[row.value,row.count]),[[0,19],[7,12],[8,0],[9,7]])
})
